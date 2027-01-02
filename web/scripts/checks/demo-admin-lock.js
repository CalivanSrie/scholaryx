'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');
const { listRoutes } = require('./fuzz-routes');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fill = (p) => p.replace(/:([a-z]+)/gi, (_, k) => (k === 'lang' ? 'en' : k === 'type' ? 'grades' : k === 'who' ? 'nobody' : 'no-such-id'));
const ADMIN_ALLOWED = ['POST /api/auth/login', 'POST /api/auth/logout', 'POST /api/auth/2fa', 'POST /api/auth/2fa/demo-pass', 'POST /api/auth/passkey/options', 'POST /api/auth/passkey/verify', 'POST /api/auth/demo/:who', 'POST /api/site-mode'];

function outcome(fn) {
  try {
    fn();
    return 'ok';
  } catch (e) {
    return `${e.status} ${e.code}`;
  }
}

function fakeGuard() {
  const { createDemoGuard } = require('../../server/lib/demo-guard');
  const access = {
    role: (id) => ['admin', 'staff', 'student', 'teacher'].includes(id),
    grantsAdmin: (id) => id === 'admin',
    holdsAdminRights: (u) => Boolean(u) && u.role === 'admin',
  };
  return createDemoGuard({ access, protectedIds: ['u-admin', 'u-staff', 'u-student', 'u-teacher'], quickTry: ['student', 'teacher', 'staff', 'admin'], uploadBytes: 10 ** 7, quotaBytes: 10 ** 12, dirs: [] });
}

const people = {
  admin: { id: 'u-admin', role: 'admin', active: true },
  staff: { id: 'u-staff', role: 'staff', active: true },
  student: { id: 'u-student', role: 'student', active: true },
  teacher: { id: 'u-teacher', role: 'teacher', active: true },
};

function writeRoutes(root) {
  return listRoutes(root).map((r) => {
    const [m, p] = r.key.split(' ');
    return { m, p, key: r.key };
  }).filter((r) => r.m !== 'GET' && r.m !== 'HEAD');
}

async function unitChecks({ check, root }) {
  const { ADMIN_WRITES } = require('../../server/lib/demo-guard');

  await check('demo admin lock: every write route the API registers is refused to an account with admin rights, except signing in and out', async () => {
    const g = fakeGuard();
    const allowed = [];
    const routes = writeRoutes(root);
    assert.ok(routes.length > 300, `write routes found: ${routes.length}`);
    for (const r of routes) {
      const p = fill(r.p);
      const got = outcome(() => {
        g.lockedRoute(r.m, p);
        g.before({ method: r.m, pathname: p, user: people.admin });
      });
      if (got === 'ok') allowed.push(r.key);
      else assert.equal(got, '403 demo_locked', r.key);
    }
    assert.deepEqual(allowed.sort(), [...ADMIN_ALLOWED].sort());
    assert.equal(ADMIN_WRITES.length, 4);
  });

  await check('demo admin lock: a route added later, any write method, and an encoded path are refused to the demo admin', async () => {
    const g = fakeGuard();
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      assert.equal(outcome(() => g.before({ method: m, pathname: '/api/a-route-added-later', user: people.admin })), '403 demo_locked', m);
    }
    for (const p of ['/api/%61dmin/users', '/api/admin//users', '/api/admin/users/', '/api/me/language', '/api/notifications/seen', '/api/requests', '/api/proof/token']) {
      assert.equal(outcome(() => g.before({ method: 'POST', pathname: p, user: people.admin })), '403 demo_locked', p);
    }
    for (const p of ['/api/admin/users', '/api/admin/audit', '/api/me', '/api/home']) {
      assert.equal(outcome(() => g.before({ method: 'GET', pathname: p, user: people.admin })), 'ok', p);
    }
  });

  await check('demo admin lock: writes under /api/admin are refused to every account and before sign-in', async () => {
    const g = fakeGuard();
    for (const user of [null, people.staff, people.student, people.teacher]) {
      for (const p of ['/api/admin/users', '/api/admin/users/u-x/roles', '/api/admin/jobs/run', '/api/%61dmin/flows']) {
        assert.equal(outcome(() => g.lockedRoute('POST', p)), '403 demo_locked', `${p} ${user ? user.role : 'anon'}`);
        assert.equal(outcome(() => g.before({ method: 'DELETE', pathname: p, user })), '403 demo_locked', p);
      }
    }
    assert.equal(outcome(() => g.lockedRoute('GET', '/api/admin/users')), 'ok');
  });

  await check('demo admin lock: students, teachers and staff keep their desk work (requests, messages, signing, attachments)', async () => {
    const g = fakeGuard();
    const desk = [
      [people.student, 'POST', '/api/requests', null],
      [people.student, 'POST', '/api/requests/r1/messages', null],
      [people.student, 'POST', '/api/requests/r1/files', 'student'],
      [people.student, 'POST', '/api/assignments/uploads', 'submission'],
      [people.teacher, 'POST', '/api/teacher/requests/r1/sign', null],
      [people.teacher, 'POST', '/api/advisors/advisees/u-student/notes', null],
      [people.staff, 'POST', '/api/staff/requests/r1/messages', null],
      [people.staff, 'POST', '/api/staff/requests/r1/status', null],
      [people.staff, 'POST', '/api/staff/requests/r1/files', 'issued'],
    ];
    for (const [user, m, p, upload] of desk) {
      assert.equal(outcome(() => g.before({ method: m, pathname: p, user, upload, req: { headers: { 'content-length': '10' } } })), 'ok', `${user.role} ${p}`);
    }
  });

  await check('demo admin lock: the indirect ways in (imports, exports, calendar feeds, delegations, sign-in links, machine keys, non-desk uploads) are closed for every demo account', async () => {
    const g = fakeGuard();
    const ways = [
      ['POST', '/api/imports/grades/preview'], ['POST', '/api/imports/grades/commit'], ['GET', '/api/imports/accounts/export'], ['GET', '/api/imports/accounts/template'],
      ['POST', '/api/calendar/feeds'], ['POST', '/api/calendar/feeds/f1/rotate'], ['POST', '/api/me/delegations'], ['POST', '/api/me/delegations/d1/delete'],
      ['POST', '/api/data-export/me'], ['POST', '/api/privacy/office/requests/p1/prepare-export'], ['POST', '/api/stats/templates/import'],
      ['GET', '/api/auth/sso'], ['GET', '/api/auth/sso/callback'], ['POST', '/api/admissions/rounds/r1/enrol'], ['GET', '/api/v1/courses'], ['POST', '/api/v1/org/units'],
      ['POST', '/api/admin/integrations/hooks'],
    ];
    for (const user of [people.staff, people.student, people.teacher]) {
      for (const [m, p] of ways) assert.equal(outcome(() => g.before({ method: m, pathname: p, user })), '403 demo_locked', `${user.role} ${m} ${p}`);
      for (const purpose of ['avatar', 'recordPhoto', 'banner', 'siteImage', 'siteVideo', 'siteFile', 'csv', 'import', 'form']) {
        assert.equal(outcome(() => g.before({ method: 'POST', pathname: '/api/some/upload', user, upload: purpose, req: { headers: {} } })), '403 demo_locked', `${user.role} ${purpose}`);
      }
    }
    assert.equal(outcome(() => g.before({ method: 'GET', pathname: '/api/imports/types', user: people.staff })), 'ok');
    assert.equal(outcome(() => g.before({ method: 'GET', pathname: '/api/calendar/feeds', user: people.student })), 'ok');
  });

  await check('demo admin lock: the sample admin account may be tried with the quick button; a turned-off one may not', async () => {
    const g = fakeGuard();
    assert.equal(g.quickTryAllowed(people.admin), true);
    assert.equal(g.quickTryAllowed({ ...people.admin, active: false }), false);
    assert.equal(g.quickTryAllowed({ id: 'u-made-here', role: 'admin' }), false, 'only sample accounts');
    assert.equal(g.adminReadOnly(people.admin), true);
    assert.equal(g.adminReadOnly(people.staff), false);
    assert.deepEqual(Object.keys(require('../../server/lib/site-mode').QUICK_TRY), ['student', 'teacher', 'staff', 'approver', 'admin']);
  });

  await check('request bodies: __proto__, constructor and prototype keys are dropped at every depth, in JSON and in plain forms', async () => {
    const { readJsonBody, readFormBody } = require('../../server/lib/http');
    const reqOf = (text) => Object.assign(Readable.from([Buffer.from(text)]), { headers: {} });
    const body = await readJsonBody(reqOf('{"__proto__":{"isAdmin":true},"a":{"constructor":{"prototype":{"x":1}},"ok":1},"list":[{"__proto__":{"y":1}}],"prototype":2}'));
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    assert.equal(own(body, '__proto__'), false);
    assert.equal(own(body, 'prototype'), false);
    assert.equal(own(body.a, 'constructor'), false);
    assert.equal(own(body.list[0], '__proto__'), false);
    assert.equal(body.a.ok, 1);
    const merged = Object.assign({}, body);
    assert.equal(merged.isAdmin, undefined);
    assert.equal(Object.getPrototypeOf(merged), Object.prototype);
    const form = await readFormBody(reqOf('__proto__=x&constructor=y&name=z'));
    assert.deepEqual(Object.keys(form), ['name']);
  });

  await check('pages: the content policy allows scripts from this site only and no framing; stored files are sent as downloads that never run', async () => {
    const { applySecurityHeaders } = require('../../server/lib/security');
    const { downloadHeaders } = require('../../server/lib/uploads');
    const headers = {};
    applySecurityHeaders({ setHeader: (k, v) => { headers[k.toLowerCase()] = v; } }, { secureCookies: false });
    const csp = headers['content-security-policy'];
    const script = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('script-src'));
    assert.equal(script, "script-src 'self'");
    assert.ok(!/unsafe-inline|unsafe-eval/.test(csp.split(';').find((s) => s.includes('script-src'))));
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.equal(headers['x-content-type-options'], 'nosniff');
    const dl = downloadHeaders({ mime: 'application/pdf', size: 3, name: '<script>x</script>.html' });
    assert.match(dl['Content-Disposition'], /^attachment;/);
    assert.ok(!dl['Content-Disposition'].includes('<'));
    assert.equal(dl['X-Content-Type-Options'], 'nosniff');
    assert.match(dl['Content-Security-Policy'], /sandbox/);
  });

  await check('pages: no script in public/js writes HTML from text (innerHTML, insertAdjacentHTML, outerHTML, document.write)', async () => {
    const found = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.js')) {
          fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
            if (/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(|document\.write(ln)?\s*\(|createContextualFragment\s*\(/.test(line)) found.push(`${path.relative(root, p)}:${i + 1}`);
          });
        }
      }
    };
    walk(path.join(root, 'public', 'js'));
    assert.deepEqual(found, []);
  });
}

function client(base) {
  let jar = '';
  async function call(method, p, { body, cookie, headers = {}, upload = false, raw = false } = {}) {
    const h = { Origin: base, ...headers };
    const use = cookie === undefined ? jar : cookie;
    if (use) h.Cookie = use;
    let payload;
    if (upload) {
      h['Content-Type'] = 'application/octet-stream';
      h['X-Scholaryx-Upload'] = '1';
      h['X-File-Name'] = 'scan.pdf';
      payload = Buffer.from('%PDF-1.4\n');
    } else if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(base + p, { method, headers: h, body: payload, redirect: 'manual' });
    for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
      const pair = c.split(';')[0];
      if (/^(__Host-)?scx_([a-z]+_)?sid=/.test(pair)) jar = /=$/.test(pair) || /Max-Age=0/i.test(c) ? '' : pair;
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
  return { call, cookie: () => jar, setCookie: (c) => { jar = c; } };
}

async function serverChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-demolock-'));
  const d = {
    private: path.join(tmp, 'private'),
    uploads: path.join(tmp, 'data', 'uploads'),
    site: path.join(tmp, 'data', 'site'),
    forms: path.join(tmp, 'data', 'files'),
    backups: path.join(tmp, 'backups'),
    json: path.join(tmp, 'data', 'db.json'),
  };
  fs.mkdirSync(d.private, { recursive: true });
  useSampleConfig(d.private);
  fs.cpSync(path.join(root, 'scripts', 'fixtures', 'files'), d.forms, { recursive: true });
  const port = await testPort(process.env.SCX_DEMOLOCK_PORT, 'SCX_DEMOLOCK_PORT');
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1', NODE_ENV: 'development',
    SCX_PRIVATE_DIR: d.private, SCX_UPLOAD_DIR: d.uploads, SCX_SITE_DIR: d.site, SCX_FORMS_DIR: d.forms, SCX_BACKUP_DIR: d.backups,
    SCX_JSON_FILE: d.json, SCX_SEED_FILE: SAMPLE_SEED, SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_SITE_MODE_LOCK: '', SCX_DEMO_DB_URL: '', SCX_DB_URL: '', SCX_TRUST_PROXY: 'true', SCX_DEMO_EMAIL_DOMAIN: '',
  };
  let log = '';
  let server = null;
  const startServer = async () => {
    server = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stdout.on('data', (x) => { log += x; });
    server.stderr.on('data', (x) => { log += x; });
    await waitForServer(server, port, () => log);
  };
  const stopServer = async () => {
    if (!server) return;
    server.kill();
    await new Promise((r) => (server.exitCode !== null ? r() : server.once('exit', r)));
    server = null;
  };
  const { call, cookie, setCookie } = client(base);
  const tryAs = async (who) => {
    setCookie('');
    const r = await call('POST', `/api/auth/demo/${who}`, { body: {}, headers: { 'X-Forwarded-For': `198.18.40.${Math.floor(Math.random() * 200) + 1}` } });
    assert.equal(r.status, 200, `${who}: ${JSON.stringify(r.data)}`);
    if (r.data.demoPass) {
      const step = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      assert.equal((await call('POST', '/api/auth/2fa/demo-pass', { body: {}, cookie: step })).status, 200, `${who}: the second step`);
    }
    return cookie();
  };
  const patient = async (method, p, options) => {
    for (let i = 0; i < 20; i++) {
      const r = await call(method, p, options);
      if (r.status !== 429) return r;
      await sleep((Number(r.headers.get('retry-after')) || 5) * 1000 + 250);
    }
    throw new Error(`${method} ${p}: still too many requests`);
  };
  try {
    await startServer();

    await check('demo admin lock (real site): no quick buttons, no quick sign-in as admin, and the admin saves as before', async () => {
      const brand = await call('GET', '/api/branding', { cookie: '' });
      assert.equal(brand.data.demoTry, undefined);
      assert.equal((await call('POST', '/api/auth/demo/admin', { body: {}, cookie: '' })).status, 404);
      setCookie('');
      const login = await call('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'scholaryx-admin' } });
      assert.equal(login.status, 200, JSON.stringify(login.data));
      const me = await call('GET', '/api/me');
      assert.equal(me.data.demoReadOnly, undefined);
      const made = await call('POST', '/api/admin/users', { body: { studentId: 'dl-real', email: 'dl-real@example.org', name: 'Real Person', role: 'student', password: 'long-enough-password-7' } });
      assert.ok(made.status < 300, JSON.stringify(made.data));
    });

    await stopServer();
    env.SCX_SITE_MODE_LOCK = 'demo';
    await startServer();
    let ready = false;
    for (let i = 0; i < 900 && !ready; i++) {
      const b = await call('GET', '/api/branding', { cookie: '' }).catch(() => ({ data: {} }));
      ready = b.data && b.data.siteMode === 'demo';
      if (!ready) await sleep(200);
    }
    assert.ok(ready, `the demo did not open:\n${log.slice(-2000)}`);

    await check('demo admin lock: the demo offers a quick button for every sample role, the admin too, and the admin signs in read-only', async () => {
      const brand = await call('GET', '/api/branding', { cookie: '' });
      assert.deepEqual(brand.data.demoTry, ['student', 'teacher', 'staff', 'approver', 'admin']);
      await tryAs('admin');
      assert.ok(cookie().startsWith('scx_demo_sid='), cookie());
      const me = await call('GET', '/api/me');
      assert.equal(me.data.user.studentId, 'admin');
      assert.equal(me.data.demoReadOnly, true);
      assert.equal(me.data.canChangePassword, false);
      assert.equal((await call('POST', '/api/auth/demo/nobody', { body: {}, cookie: '' })).status, 404);
    });

    await check('time between steps: visitors who share one demo account at the same moment do not wait for each other and none is refused', async () => {
      const visitors = [];
      for (let i = 0; i < 8; i += 1) visitors.push(await tryAs('student'));
      assert.equal(new Set(visitors).size, 8, 'a session each');
      const send = async (mine) => {
        const from = Date.now();
        const r = await call('POST', '/api/workflow/cases/wf_not_there_at_all/decide', { body: { action: 'approve', version: 'x' }, cookie: mine });
        return { status: r.status, ms: Date.now() - from };
      };
      await send(visitors[0]);
      await sleep(700);
      const all = await Promise.all(visitors.map(send));
      assert.deepEqual(all.map((r) => r.status), visitors.map(() => 404));
      assert.ok(all.filter((r) => r.ms < 1400).length === all.length, `nobody waits for another: ${all.map((r) => r.ms).join(' ')}`);
      const twice = await Promise.all([send(visitors[1]), send(visitors[1])]);
      assert.deepEqual(twice.map((r) => r.status), [404, 404], 'pressed twice by accident');
    });

    await check('demo admin lock: the demo admin opens the back office (read only)', async () => {
      await tryAs('admin');
      for (const p of ['/api/admin/users', '/api/admin/audit', '/api/home']) {
        const r = await patient('GET', p);
        assert.equal(r.status, 200, `${p}: ${r.status} ${JSON.stringify(r.data).slice(0, 120)}`);
      }
      const page = await patient('GET', '/console', { raw: true, headers: { Accept: 'text/html' } });
      assert.equal(page.status, 200);
    });

    await check('demo admin lock: the demo admin cannot write through any registered route, in /api/admin or elsewhere, and leaves no change behind', async () => {
      const adminCookie = await tryAs('admin');
      const before = (await patient('GET', '/api/admin/users?q=dl-')).data.users.length;
      let refused = 0;
      for (const r of writeRoutes(root)) {
        if (ADMIN_ALLOWED.includes(r.key)) continue;
        const p = fill(r.p);
        let res = await patient(r.m, p, { body: {}, cookie: adminCookie });
        if ([400, 415].includes(res.status) && /upload|octet/.test(String(res.data && res.data.error))) res = await patient(r.m, p, { upload: true, cookie: adminCookie });
        assert.ok(res.status < 500, `${r.key}: ${res.status}`);
        if (res.status === 404) {
          const anon = await patient(r.m, p, { body: {}, cookie: '' });
          assert.equal(anon.status, 404, `${r.key}: gone for the admin only (${anon.status})`);
          continue;
        }
        assert.deepEqual([res.status, res.data.error], [403, 'demo_locked'], `${r.key}: ${res.status} ${JSON.stringify(res.data).slice(0, 120)}`);
        refused += 1;
      }
      assert.ok(refused > 250, `refused: ${refused}`);
      for (const [m, p] of [['PUT', '/api/admin/users'], ['DELETE', '/api/admin/users/u-demo-student'], ['PATCH', '/api/requests']]) {
        const res = await patient(m, p, { body: {}, cookie: adminCookie });
        assert.ok([403, 404, 405].includes(res.status), `${m} ${p}: ${res.status}`);
      }
      const made = await patient('POST', '/api/admin/users', { body: { studentId: 'dl-demo', email: 'dl-demo@example.org', name: 'Visitor', role: 'student', password: 'long-enough-password-8' }, cookie: adminCookie });
      assert.deepEqual([made.status, made.data.error], [403, 'demo_locked']);
      assert.equal((await patient('GET', '/api/admin/users?q=dl-', { cookie: adminCookie })).data.users.length, before);
      const v1 = await patient('GET', '/api/v1/courses', { cookie: '', headers: { Authorization: 'Bearer scx_made_up_key' } });
      assert.deepEqual([v1.status, v1.data.error], [403, 'demo_locked']);
      const out = await call('POST', '/api/auth/logout', { body: {}, cookie: adminCookie });
      assert.equal(out.status, 200, 'signing out still works');
    });

    await check('demo admin lock: a student sends a request, staff answer it and a teacher offers office hours on the demo', async () => {
      await tryAs('student');
      const sent = await patient('POST', '/api/requests', { body: { contact: { phone: '+66812345678', email: 'student@example.edu' }, itemId: 'transcript-en', answers: {} } });
      assert.ok(sent.status < 300, `student request: ${JSON.stringify(sent.data)}`);
      await tryAs('staff');
      const list = await patient('GET', '/api/staff/requests?status=');
      assert.equal(list.status, 200, JSON.stringify(list.data).slice(0, 200));
      const one = list.data.requests[0];
      assert.ok(one, 'a request for staff');
      const msg = await patient('POST', `/api/staff/requests/${one.id}/messages`, { body: { text: 'a question from staff' } });
      assert.ok(msg.status < 300, `staff message: ${JSON.stringify(msg.data)}`);
      await tryAs('teacher');
      const day = new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10);
      const slots = await patient('POST', '/api/advisors/appointments', { body: { items: [{ date: day, start: '09:00', end: '09:30', mode: 'in_person', place: 'Room 101' }] } });
      assert.ok(slots.status < 300, `teacher office hours: ${JSON.stringify(slots.data)}`);
    });
  } finally {
    await stopServer();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function demoAdminLockChecks({ check, root }) {
  await unitChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { demoAdminLockChecks };
