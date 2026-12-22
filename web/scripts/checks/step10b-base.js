'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');

const STEP10A = ['calendarFeeds', 'dataQuality', 'systemHealth', 'execDashboard', 'accessLog'];
const NEW_FEATURES = {
  privacy: { requires: ['workflow'], defaultOn: true },
  dataExport: { requires: [], defaultOn: true },
  retention: { requires: ['workflow'], defaultOn: true },
  statsExport: { requires: ['execDashboard'], defaultOn: true },
  integrations: { requires: [], defaultOn: false },
  backups: { requires: [], defaultOn: true },
};
const NEW_RIGHTS = {
  'privacy.manage': { group: 'manage', feature: ['privacy', 'retention'], rootOnly: true, protected: true },
  'stats.export': { group: 'manage', feature: 'statsExport', rootOnly: false, protected: false },
  'stats.manage': { group: 'manage', feature: 'statsExport', rootOnly: true, protected: false },
  'admin.integrations': { group: 'admin', feature: 'integrations', rootOnly: true, protected: true },
  'admin.backups': { group: 'admin', feature: 'backups', rootOnly: true, protected: false },
};
const STEP10B_GRANTS = {
  registrar: ['stats.export', 'stats.manage'],
  admin: ['admin.backups'],
};
const EMITS = [
  ['server/lib/workflow/engine.js', "appEvents.emit('case.decided', { caseId: c.id, type: c.type, status: c.status, unitId: c.unitId });"],
  ['server/lib/docgen/index.js', "appEvents.emit('document.issued', { documentId: record.id, templateKey: record.templateKey, subjectUserId: record.subjectUserId });"],
  ['server/lib/docgen/index.js', "appEvents.emit('document.revoked', { documentId: done.id, templateKey: done.templateKey, subjectUserId: done.subjectUserId });"],
  ['server/lib/announcements/index.js', "if (saved.fanout === 'none') appEvents.emit('announcement.published', { announcementId: saved.id, audienceKind: saved.audience && saved.audience.kind });"],
  ['server/lib/announcements/fanout.js', "if (done) appEvents.emit('announcement.published', { announcementId: cur.id, audienceKind: cur.audience && cur.audience.kind });"],
  ['server/lib/account-rules.js', "if (created) appEvents.emit('account.created', { userId: created.id, kind: appEvents.accountKind(created) });"],
  ['server/lib/dirsync/index.js', "appEvents.emit('account.created', { userId: made.id, kind: appEvents.accountKind(made) });"],
  ['server/api/users.js', "if (turnsOff && updated) appEvents.emit('account.deactivated', { userId: target.id, kind: appEvents.accountKind(updated) });"],
  ['server/lib/dirsync/index.js', "appEvents.emit('account.deactivated', { userId: fresh.id, kind: appEvents.accountKind(fresh) });"],
];

function fakeRegistry(roles, handled) {
  const store = new Map(roles.map((r) => [r.id, { ...r, permissions: [...r.permissions] }]));
  let overrides = { registrySetup: { handled } };
  const audits = [];
  const db = {
    listRoles: async () => [...store.values()].map((r) => ({ ...r, permissions: [...r.permissions] })),
    updateRole: async (id, patch) => store.set(id, { ...store.get(id), ...patch }),
    listUsers: async () => [],
  };
  const settings = {
    getOverrides: () => overrides,
    saveOverrides: (next) => { overrides = next; },
    audit: (a) => audits.push(a),
  };
  const access = { reload: async () => {}, assignmentsOf: () => [], holdsAdminRights: () => false };
  return { db, settings, access, store, audits, overrides: () => overrides };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function fakeReq({ method = 'GET', headers = {}, body = '' } = {}) {
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  req.method = method;
  req.headers = { host: 'localhost', ...headers };
  req.socket = { remoteAddress: '127.0.0.1' };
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

async function step10bBaseChecks({ check, root, call = null, signIn = null }) {
  const F = require('../../server/lib/features');
  const P = require('../../server/lib/permissions');
  const M = require('../../server/lib/registration/migrate');
  const { createAccess } = require('../../server/lib/access');
  const events = require('../../server/lib/events');
  const { createMachineRoutes, isMachinePath } = require('../../server/lib/machine-routes');
  const { LOCKED_ROUTES } = require('../../server/lib/demo-guard');
  const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

  await check('step 10b base: the six systems follow the step 10a ones in the manage group, in contract order, with integrations off by default', async () => {
    const manage = F.FEATURES.filter((f) => f.group === 'manage').map((f) => f.key);
    assert.deepEqual(manage, [...STEP10A, ...Object.keys(NEW_FEATURES)]);
    for (const [key, want] of Object.entries(NEW_FEATURES)) {
      const f = F.byKey.get(key);
      assert.deepEqual({ requires: f.requires, defaultOn: f.defaultOn }, want, key);
      assert.equal(f.core, false, key);
      assert.ok(F.SWITCHABLE.includes(key), key);
      for (const part of ['name', 'description']) for (const lang of ['en', 'th']) assert.ok(f[part][lang], `${key} ${part}.${lang}`);
    }
    assert.equal(F.byKey.get('integrations').name.en, 'Connections: API keys and webhooks');
    const features = F.createFeatures({ settings: null, env: {} });
    assert.equal(features.on('integrations'), false, 'integrations stays off until an admin turns it on');
    assert.equal(features.on('backups'), true);
    assert.ok(F.dependentsOf('workflow').includes('privacy') && F.dependentsOf('workflow').includes('retention'));
    assert.ok(F.dependentsOf('execDashboard').includes('statsExport'));
  });

  await check('step 10b base: the five rights exist with their groups, systems and scope, the two protected ones are protected and system.mode stays last', async () => {
    for (const [key, want] of Object.entries(NEW_RIGHTS)) {
      const p = P.byKey.get(key);
      assert.ok(p, key);
      assert.deepEqual({ group: p.group, feature: p.feature, rootOnly: p.rootOnly, protected: P.PROTECTED.has(key) }, want, key);
      for (const lang of ['en', 'th']) assert.ok(p.name[lang], `${key} ${lang}`);
    }
    assert.ok(P.PRIVILEGED.has('admin.backups') && P.PRIVILEGED.has('admin.integrations'), 'admin group rights are privileged');
    assert.equal(P.PERMISSIONS[P.PERMISSIONS.length - 1].key, 'system.mode');
    const keys = P.PERMISSIONS.map((p) => p.key);
    assert.deepEqual(keys.slice(-6, -1), Object.keys(NEW_RIGHTS), 'the five rights sit just before system.mode');
    assert.deepEqual(P.BUILT_IN_ROLES.find((r) => r.id === 'admin').permissions, ['requests.own', 'admin.settings', 'admin.users', 'admin.audit', 'admin.roles', 'admin.org', 'workflow.manage', 'site.edit', 'faculty.site', 'translate.use', 'docgen.manage', 'system.mode']);
    for (const r of P.BUILT_IN_ROLES) for (const key of Object.keys(NEW_RIGHTS)) assert.ok(!r.permissions.includes(key), `${r.id} built-in list keeps ${key} out`);
    assert.deepEqual(P.ADMIN_GRANTS, ['admin.health', 'quality.view', 'admin.backups']);
  });

  await check('step 10b base: GRANTS give statistics to the registrar and backups to the admin role, and nobody gets privacy.manage or admin.integrations', async () => {
    for (const [roleId, rights] of Object.entries(STEP10B_GRANTS)) for (const k of rights) assert.ok(M.GRANTS[roleId].includes(k), `${roleId} +${k}`);
    assert.deepEqual(M.GRANTS.admin, P.ADMIN_GRANTS, 'the stored admin row follows ADMIN_GRANTS');
    for (const [roleId, rights] of Object.entries(M.GRANTS)) {
      assert.ok(!rights.includes('privacy.manage') && !rights.includes('admin.integrations'), roleId);
      for (const k of rights) if (k in NEW_RIGHTS) assert.ok((STEP10B_GRANTS[roleId] || []).includes(k), `${roleId} gets no other step 10b right (${k})`);
    }
  });

  await check('step 10b base: an install that handled every older right gives the step 10b rights once, and a second start changes nothing', async () => {
    const step10b = new Set(Object.values(STEP10B_GRANTS).flat());
    const older = [...new Set(Object.values(M.GRANTS).flat())].filter((k) => !step10b.has(k)).sort();
    const defaults = P.defaultRoles({}).map((r) => ({ ...r, permissions: P.cleanPermissions([...r.permissions, ...(M.GRANTS[r.id] || []).filter((k) => !step10b.has(k))]) }));
    const reg = fakeRegistry(defaults, older);
    await M.grantRoles(reg);
    for (const k of STEP10B_GRANTS.registrar) assert.ok(reg.store.get('registrar').permissions.includes(k), `registrar has ${k}`);
    assert.ok([...reg.store.values()].every((r) => !r.permissions.includes('privacy.manage') && !r.permissions.includes('admin.integrations')));
    const handled = reg.overrides().registrySetup.handled;
    for (const k of step10b) assert.ok(handled.includes(k), `${k} handled`);
    const before = JSON.stringify([...reg.store.values()]);
    await M.grantRoles(reg);
    assert.equal(JSON.stringify([...reg.store.values()]), before, 'a second start changes nothing');
  });

  await check('step 10b base: the admin role holds backups at the root only, the registrar holds statistics, and a switched-off system takes its rights away', async () => {
    const units = [
      { id: 'ou_uni', kind: 'university', parentId: null, code: 'uni', name: { en: 'U' }, active: true },
      { id: 'ou_fa', kind: 'faculty', parentId: 'ou_uni', code: 'fa', name: { en: 'Faculty A' }, active: true },
    ];
    const roles = P.defaultRoles({}).map((r) => ({ ...r, permissions: P.cleanPermissions([...r.permissions, ...(M.GRANTS[r.id] || [])]) }));
    const person = (roleId, scopeUnitId) => ({ id: `p-${roleId}-${scopeUnitId}`, role: roleId, orgUnitId: 'ou_fa', roles: [{ roleId, scopeUnitId }] });
    const access = createAccess({});
    access.useOrg({ units, roles });
    assert.ok(access.can(person('admin', 'ou_uni'), 'admin.backups', { unitId: 'ou_uni' }));
    assert.ok(!access.can(person('admin', 'ou_fa'), 'admin.backups'), 'backups are root only');
    assert.ok(!access.can(person('admin', 'ou_uni'), 'privacy.manage') && !access.can(person('admin', 'ou_uni'), 'admin.integrations'));
    assert.ok(access.can(person('registrar', 'ou_fa'), 'stats.export', { unitId: 'ou_fa' }));
    assert.ok(!access.can(person('registrar', 'ou_fa'), 'stats.manage'), 'templates are root only');
    assert.ok(access.can(person('registrar', 'ou_uni'), 'stats.manage', { unitId: 'ou_uni' }));
    for (const r of P.BUILT_IN_ROLES) {
      assert.ok(!access.rolePermissions(r.id).has('privacy.manage'), r.id);
      assert.ok(!access.rolePermissions(r.id).has('admin.integrations'), r.id);
    }
    const offWith = (keys) => {
      const a = createAccess({}, { features: { on: (k) => ![].concat(k).every((x) => keys.includes(x)) } });
      a.useOrg({ units, roles });
      return a;
    };
    assert.ok(!offWith(['backups']).can(person('admin', 'ou_uni'), 'admin.backups'), 'backups off = the right is gone');
    assert.ok(!offWith(['statsExport']).can(person('registrar', 'ou_uni'), 'stats.export'));
  });

  await check('step 10b base: events carry only the schema keys as ids or codes, run after the caller returns, and a failing listener never reaches the caller', async () => {
    assert.deepEqual(Object.keys(events.EVENTS), ['case.decided', 'document.issued', 'document.revoked', 'announcement.published', 'account.created', 'account.deactivated']);
    assert.deepEqual(events.EVENTS['case.decided'], ['caseId', 'type', 'status', 'unitId']);
    assert.deepEqual(events.EVENTS['document.issued'], ['documentId', 'templateKey', 'subjectUserId']);
    assert.deepEqual(events.EVENTS['announcement.published'], ['announcementId', 'audienceKind']);
    assert.deepEqual(events.EVENTS['account.deactivated'], ['userId', 'kind']);
    assert.equal(events.emit('case.decided', { caseId: 'wf_x' }), null, 'nobody listening: nothing happens');
    assert.equal(events.emit('no.such.event', { a: 1 }), null);
    assert.throws(() => events.on('no.such.event', () => {}));
    assert.throws(() => events.on('case.decided', 'not a function'));
    const got = [];
    const off = events.on('case.decided', (e) => got.push(e));
    const offBad = events.on('case.decided', () => { throw Object.assign(new Error('boom with secret text'), { code: 'boom' }); });
    const offLate = events.on('case.decided', async () => { throw new Error('late'); });
    const warns = [];
    const warn = console.warn;
    console.warn = (...x) => warns.push(x.join(' '));
    try {
      const id = events.emit('case.decided', { caseId: 'wf_abc123', type: 'records.change', status: 'approved', unitId: null, note: 'GPA 3.99 planted', extra: { x: 1 } });
      assert.match(id, /^ev_[0-9a-f-]{36}$/);
      assert.equal(got.length, 0, 'listeners run after the caller has returned');
      await tick();
      await tick();
      assert.equal(got.length, 1);
      assert.equal(got[0].id, id);
      assert.equal(got[0].event, 'case.decided');
      assert.ok(Number.isFinite(Date.parse(got[0].at)));
      assert.deepEqual(got[0].data, { caseId: 'wf_abc123', type: 'records.change', status: 'approved', unitId: null });
      assert.ok(Object.isFrozen(got[0]) && Object.isFrozen(got[0].data));
      assert.ok(warns.every((w) => !w.includes('secret') && !w.includes('wf_abc123')), 'a failing listener is logged by code only');
      events.emit('case.decided', { caseId: 'has space', type: 'x'.repeat(200), status: 42 });
      await tick();
      await tick();
      assert.deepEqual(got[1].data, { caseId: null, type: null, status: null, unitId: null }, 'values that are not ids or codes are dropped');
    } finally {
      console.warn = warn;
      off();
      offBad();
      offLate();
    }
    const accounts = [];
    const offAccount = events.on('account.created', (e) => accounts.push(e.data));
    try {
      events.emit('account.created', { userId: 'u_1', kind: 'student', name: 'Planted Name', email: 'x@example.edu' });
      events.emit('account.created', { userId: 'u_2', kind: 'admin' });
      await tick();
      await tick();
      assert.deepEqual(accounts, [{ userId: 'u_1', kind: 'student' }, { userId: 'u_2', kind: null }]);
    } finally {
      offAccount();
    }
    events.emit('case.decided', { caseId: 'wf_after_off' });
    await tick();
    assert.equal(got.length, 2, 'off() stops a listener');
    assert.equal(events.accountKind({ role: 'student' }), 'student');
    assert.equal(events.accountKind({ role: 'teacher' }), 'staff');
  });

  await check('step 10b base: each emit point holds exactly one events.emit line after its write', async () => {
    const counts = new Map();
    for (const [file, line] of EMITS) {
      const source = read(...file.split('/'));
      assert.ok(source.includes(line), `${file}: ${line.slice(0, 60)}`);
      assert.ok(/const appEvents = require\('(\.\.?\/)+(lib\/)?events'\);/.test(source), `${file} loads the events module`);
      counts.set(file, (counts.get(file) || 0) + 1);
    }
    for (const [file, n] of counts) assert.equal((read(...file.split('/')).match(/appEvents\.emit\(/g) || []).length, n, `${file} has no other emit`);
  });

  await check('step 10b base: a machine route needs ctx.machineAuth (else 404), never reads cookies or sessions, passes the key and no user, and answers no-store', async () => {
    assert.ok(isMachinePath('/api/v1/org/units') && isMachinePath('/api/v1') && !isMachinePath('/api/v1x') && !isMachinePath('/api/admin'));
    const seen = { sessions: 0, locked: 0 };
    const ctx = {
      features: { on: (k) => k !== 'offSystem' },
      auth: { currentUser: async () => { seen.sessions += 1; throw new Error('sessions are never read under /api/v1/'); } },
      demoGuard: null,
    };
    const taken = [];
    const machine = createMachineRoutes(ctx, { take: (ip) => taken.push(ip), ipOf: () => '203.0.113.9' });
    const compile = (pattern) => {
      const keys = [];
      const source = pattern.split(/(:\w+)/).map((part) => {
        if (!/^:\w+$/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        keys.push(part.slice(1));
        return '([^/]+)';
      }).join('');
      return { re: new RegExp(`^${source}$`), keys };
    };
    const handled = [];
    const handler = async (args) => {
      handled.push(args);
      return { items: [], next: null };
    };
    machine.add({ method: 'GET', pattern: '/api/v1/org/units', ...compile('/api/v1/org/units'), handler, feature: 'integrations', machine: { scope: 'org.read' } });
    machine.add({ method: 'GET', pattern: '/api/v1/people/:id', ...compile('/api/v1/people/:id'), handler, feature: 'integrations', machine: { scope: 'people.read' } });
    machine.add({ method: 'POST', pattern: '/api/v1/echo', ...compile('/api/v1/echo'), handler, feature: 'integrations', machine: { scope: 'org.read' } });
    machine.add({ method: 'GET', pattern: '/api/v1/off', ...compile('/api/v1/off'), handler, feature: 'offSystem', machine: { scope: 'org.read' } });
    assert.throws(() => machine.add({ method: 'GET', pattern: '/api/v1/x', ...compile('/api/v1/x'), handler }), /machine route with a scope/);
    assert.throws(() => machine.add({ method: 'GET', pattern: '/api/v1/x', ...compile('/api/v1/x'), handler, machine: { scope: 'Bad Scope' } }));
    assert.throws(() => machine.add({ method: 'GET', pattern: '/api/v1/x', ...compile('/api/v1/x'), handler, machine: { scope: 'org.read' }, upload: 'form' }));
    assert.throws(() => machine.add({ method: 'GET', pattern: '/api/other', ...compile('/api/other'), handler, machine: { scope: 'org.read' } }));
    assert.equal(machine.size(), 4);

    const cookieHeaders = { cookie: 'scx_sid=planted-session-cookie', origin: 'https://evil.example', authorization: 'Bearer scx_TESTKEY0_planted' };
    const run = async (method, pathname, { headers = cookieHeaders, body = '' } = {}) => {
      const res = fakeRes();
      const state = { reading: false };
      try {
        await machine.dispatch(fakeReq({ method, headers, body }), res, new URL(pathname, 'http://localhost'), state);
        return { status: res.statusCode, res, body: res.sent ? JSON.parse(res.sent) : null };
      } catch (err) {
        return { status: err.status, code: err.code || err.message, res };
      }
    };
    let r = await run('GET', '/api/v1/org/units');
    assert.deepEqual([r.status, r.code], [404, 'not_found'], 'no ctx.machineAuth: 404');
    assert.equal(r.res.headers['cache-control'], 'no-store');
    assert.equal(handled.length, 0);

    const authCalls = [];
    ctx.machineAuth = async (req, info) => {
      authCalls.push(info);
      const h = req.headers.authorization || '';
      if (h === 'Bearer scx_TESTKEY0_planted') return { keyId: 'ak_test', scopes: ['org.read', 'Bad Scope'], unitId: 'ou_uni', secret: 'never passed on' };
      if (h === 'Bearer odd') return { keyId: 'has space', scopes: [] };
      return null;
    };
    r = await run('GET', '/api/v1/org/units');
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.deepEqual(r.body, { items: [], next: null });
    assert.equal(r.res.headers['cache-control'], 'no-store');
    assert.equal(handled.length, 1);
    assert.equal(handled[0].user, null, 'no user under /api/v1/');
    assert.deepEqual(handled[0].machine, { keyId: 'ak_test', scopes: ['org.read'], unitId: 'ou_uni' });
    assert.ok(Object.isFrozen(handled[0].machine));
    assert.deepEqual(authCalls[0], { scope: 'org.read', method: 'GET', pathname: '/api/v1/org/units' });
    assert.equal(seen.sessions, 0, 'cookies and sessions are ignored');
    assert.deepEqual(taken, ['203.0.113.9'], 'the address limit counts the call');

    r = await run('POST', '/api/v1/echo', { body: '{"a":1}' });
    assert.equal(r.status, 200, 'no CSRF rule: no cookies are used');
    assert.deepEqual(handled[1].body, { a: 1 });
    assert.equal(seen.sessions, 0);

    r = await run('GET', '/api/v1/people/u_1');
    assert.deepEqual([r.status, r.code], [403, 'scope_missing'], 'a key without the route scope is refused even if the hook let it through');
    r = await run('GET', '/api/v1/org/units', { headers: { cookie: 'scx_sid=planted' } });
    assert.deepEqual([r.status, r.code], [401, 'invalid_key'], 'a cookie alone is not a key');
    r = await run('GET', '/api/v1/org/units', { headers: { authorization: 'Bearer odd' } });
    assert.deepEqual([r.status, r.code], [401, 'invalid_key']);
    r = await run('GET', '/api/v1/off');
    assert.deepEqual([r.status, r.code], [404, 'not_found'], 'a switched-off system: 404 before the key is checked');
    r = await run('GET', '/api/v1/nothing-here');
    assert.deepEqual([r.status, r.code], [404, 'not_found'], 'not a machine route: 404');
    r = await run('DELETE', '/api/v1/org/units');
    assert.deepEqual([r.status, r.code], [404, 'not_found'], 'another method: 404');
    assert.equal(seen.sessions, 0);

    ctx.demoGuard = { lockedRoute: () => { seen.locked += 1; const e = new Error('demo_locked'); e.status = 403; e.code = 'demo_locked'; throw e; } };
    r = await run('GET', '/api/v1/org/units');
    assert.deepEqual([r.status, r.code, seen.locked], [403, 'demo_locked', 1], 'demo mode locks the machine routes');
  });

  await check('step 10b base: the router sends every /api/v1/ path to the machine routes, and demo mode locks the 10b strict routes', async () => {
    const router = read('server', 'router.js');
    assert.ok(router.includes('if (isMachinePath(url.pathname)) return machineRoutes.dispatch(req, res, url, state);'));
    assert.ok(router.includes('if (machine || isMachinePath(pattern)) {'));
    const locked = (method, p) => LOCKED_ROUTES.some(([m, re]) => (m === null || m === method) && re.test(p));
    for (const p of ['/api/v1', '/api/v1/people', '/api/privacy/settings', '/api/admin/integrations/keys', '/api/admin/integrations', '/api/retention/rules', '/api/retention/rules/signIns/propose', '/api/admin/backups/run']) {
      assert.ok(locked('POST', p) && locked('GET', p), p);
    }
    for (const p of ['/api/privacy/me', '/api/retention/kinds', '/api/data-export/me', '/api/stats/templates']) assert.ok(!locked('GET', p), `${p} stays open in demo mode`);
  });

  await check('step 10b base: the /privacy page lists the five step 10b parts after the views part, each with its own system and module', async () => {
    const source = read('public', 'js', 'pages', 'privacy-parts.js');
    const { PRIVACY_PARTS } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${Math.random()}`);
    assert.deepEqual(PRIVACY_PARTS.map((p) => [p.id, p.feature, p.module]), [
      ['views', 'accessLog', './privacy-views.js'],
      ['notice', 'privacy', './privacy-notice-part.js'],
      ['consent', 'privacy', './privacy-consent.js'],
      ['requests', 'privacy', './privacy-requests.js'],
      ['export', 'dataExport', './privacy-export.js'],
      ['retention', 'retention', './privacy-retention.js'],
    ]);
    for (const p of PRIVACY_PARTS) assert.match(p.label, /^[a-z]+\.[a-z.]+$/, p.id);
  });

  if (call && signIn) {
    await check('step 10b base: on the running server every /api/v1/ path answers 404 with a signed-in cookie, sets no cookie, and the admin role holds backups', async () => {
      await signIn('admin', 'scholaryx-admin');
      const admin = (await call('GET', '/api/me')).data;
      assert.ok(admin.permissions.includes('admin.backups'));
      assert.ok(!admin.permissions.includes('privacy.manage') && !admin.permissions.includes('admin.integrations'));
      for (const [method, url] of [['GET', '/api/v1/org/units'], ['GET', '/api/v1'], ['POST', '/api/v1/people']]) {
        const r = await call(method, url, method === 'POST' ? { body: {} } : {});
        assert.equal(r.status, 404, `${method} ${url}: ${r.status}`);
        assert.equal(r.headers.get('cache-control'), 'no-store', url);
        assert.equal(r.headers.getSetCookie().length, 0, `${url} sets no cookie`);
      }
      assert.equal((await call('GET', '/api/me')).status, 200, 'the session still works');
    });
  }
}

module.exports = { step10bBaseChecks };
