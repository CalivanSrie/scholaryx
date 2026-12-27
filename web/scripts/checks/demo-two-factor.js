'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function withLock(value, fn) {
  const saved = process.env.SCX_SITE_MODE_LOCK;
  process.env.SCX_SITE_MODE_LOCK = value;
  const restore = () => {
    if (saved === undefined) delete process.env.SCX_SITE_MODE_LOCK;
    else process.env.SCX_SITE_MODE_LOCK = saved;
  };
  return Promise.resolve().then(fn).finally(restore);
}

function fakeRes() {
  const headers = new Map();
  return {
    getHeader: (k) => headers.get(k.toLowerCase()),
    setHeader: (k, v) => headers.set(k.toLowerCase(), v),
    cookie() {
      const set = [].concat(headers.get('set-cookie') || []);
      return set.map((c) => c.split(';')[0]).filter((pair) => !pair.endsWith('=')).join('; ');
    },
  };
}

async function unitChecks({ check }) {
  const { register } = require('../../server/api/twofactor');
  const { createSecondStep } = require('../../server/lib/second-step');

  const people = new Map([
    ['u-staff', { id: 'u-staff', studentId: 'staff-001', name: 'Staff', role: 'staff', roles: ['staff'] }],
    ['u-student', { id: 'u-student', studentId: '64000001', name: 'Student', role: 'student', roles: ['student'] }],
    ['u-new', { id: 'u-new', studentId: 'made-in-demo', name: 'Visitor', role: 'staff', roles: ['staff'] }],
  ]);
  const protectedIds = new Set(['u-staff', 'u-student']);

  function setUp({ siteMode = 'demo', guard = true } = {}) {
    const secondStep = createSecondStep({ secure: false });
    const sessions = [];
    const routes = {};
    const ctx = {
      db: {
        async findUserById(id) { return people.has(id) ? { ...people.get(id) } : null; },
        async updateUser(id, patch) { people.set(id, { ...people.get(id), ...patch }); return people.get(id); },
      },
      config: { app: { server: {} }, branding: {} },
      settings: { audit() {} },
      access: {
        twoFactorRequired: () => false,
        roleIdsOf: (u) => u.roles || [],
        roleTwoFactor: (id) => id === 'admin' || id === 'staff',
        homePath: (u) => (u.role === 'staff' ? '/staff' : '/home'),
      },
      auth: { startSession(res, user) { sessions.push(user.id); }, endAllSessions() {} },
      features: { on: () => true },
      siteMode,
      demoGuard: guard ? { isProtected: (u) => Boolean(u) && protectedIds.has(u.id) } : null,
      secondStep,
    };
    register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, ctx);
    const waiting = (userId, demo) => {
      const res = fakeRes();
      secondStep.begin(res, people.get(userId), { demo });
      return { headers: { cookie: res.cookie() }, socket: { remoteAddress: '127.0.0.1' } };
    };
    const pass = (req) => routes['POST /api/auth/2fa/demo-pass']({ req, res: fakeRes(), body: {} })
      .then((out) => ({ ok: true, out }), (err) => ({ ok: false, status: err.status, code: err.code }));
    return { routes, sessions, waiting, pass, secondStep };
  }

  await check('demo two-step: on a demo locked by SCX_SITE_MODE_LOCK the pass button signs in a sample account whose role needs two-step, once', async () => {
    await withLock('demo', async () => {
      const t = setUp();
      const req = t.waiting('u-staff', true);
      const first = await t.pass(req);
      assert.equal(first.ok, true, JSON.stringify(first));
      assert.equal(first.out.user.studentId, 'staff-001');
      assert.equal(first.out.home, '/staff');
      assert.deepEqual(t.sessions, ['u-staff']);
      const again = await t.pass(req);
      assert.deepEqual([again.status, again.code], [401, 'two_factor_expired'], 'the waiting step is used up');
      assert.deepEqual(t.sessions, ['u-staff']);
    });
  });

  await check('demo two-step: the pass button refuses a sign-in that is not a demo one, an account made in the demo, a role without two-step and no waiting step', async () => {
    await withLock('demo', async () => {
      const t = setUp();
      const realStep = await t.pass(t.waiting('u-staff', false));
      assert.deepEqual([realStep.status, realStep.code], [401, 'two_factor_expired'], 'a step waiting for a real code');
      const made = await t.pass(t.waiting('u-new', true));
      assert.deepEqual([made.status, made.code], [401, 'two_factor_expired'], 'an account made in the demo');
      const student = await t.pass(t.waiting('u-student', true));
      assert.deepEqual([student.status, student.code], [401, 'two_factor_expired'], 'a role without two-step');
      const none = await t.pass({ headers: {}, socket: { remoteAddress: '127.0.0.1' } });
      assert.deepEqual([none.status, none.code], [401, 'two_factor_expired'], 'nothing waiting');
      assert.deepEqual(t.sessions, []);
    });
  });

  await check('demo two-step: a demo sign-in waiting for its step is never passed by a typed code', async () => {
    await withLock('demo', async () => {
      const t = setUp();
      const req = t.waiting('u-staff', true);
      const typed = await t.routes['POST /api/auth/2fa']({ req, res: fakeRes(), body: { code: '123456' } }).then(() => 'ok', (e) => e.code);
      assert.equal(typed, 'wrong_code');
      assert.deepEqual(t.sessions, []);
      assert.equal(people.get('u-staff').twoFactor && people.get('u-staff').twoFactor.secret, undefined, 'no two-step secret is written to the sample account');
    });
  });

  await check('demo two-step: without the demo lock, on the real site or with no demo guard the pass route is not there (404)', async () => {
    for (const [lock, options] of [['', {}], ['real', {}], ['demo', { siteMode: 'real' }], ['demo', { guard: false }], ['nonsense', {}]]) {
      await withLock(lock, async () => {
        const t = setUp(options);
        const r = await t.pass(t.waiting('u-staff', true));
        assert.deepEqual([r.status, r.code], [404, 'not_found'], `lock "${lock}" ${JSON.stringify(options)}`);
        assert.deepEqual(t.sessions, []);
      });
    }
  });
}

const STUBS = {
  'core/api.js': [
    'export const calls = [];',
    'let answer = async () => ({});',
    'export function answerWith(fn) { answer = fn; }',
    'export async function api(url, options) { calls.push([url, options]); return answer(url, options); }',
  ],
  'core/dom.js': [
    'export const found = new Map();',
    'export function $(selector) { return found.get(selector) || null; }',
    'function el(tag, props, children) {',
    '  const node = { tag, props: props || {}, children, hidden: false, disabled: false, textContent: "", attrs: {}, listeners: {} };',
    '  node.setAttribute = (k, v) => { node.attrs[k] = v; };',
    '  node.removeAttribute = (k) => { delete node.attrs[k]; };',
    '  node.addEventListener = (k, fn) => { node.listeners[k] = fn; };',
    '  node.replaceWith = (other) => { node.replacedBy = other; };',
    '  node.replaceChildren = (...kids) => { node.children = kids; };',
    '  node.remove = () => { node.removed = true; };',
    '  node.focus = () => {};',
    '  node.select = () => {};',
    '  if (node.props.hidden === true) node.hidden = true;',
    '  return node;',
    '}',
    'export function h(tag, props, ...children) { return el(tag, props, children.flat(Infinity).filter((c) => c != null && c !== false)); }',
  ],
  'core/i18n.js': ['export const t = (key) => key;'],
  'core/errors.js': ['export const errorText = (err) => err.code;', 'export const attemptsText = (err) => err.code;'],
};

async function loadComponents(root, dir) {
  fs.mkdirSync(path.join(dir, 'core'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'components'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n');
  for (const [file, lines] of Object.entries(STUBS)) fs.writeFileSync(path.join(dir, file), `${lines.join('\n')}\n`);
  for (const name of ['two-factor-step.js', 'demo-try.js']) fs.copyFileSync(path.join(root, 'public', 'js', 'components', name), path.join(dir, 'components', name));
  const load = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  return { api: await load('core/api.js'), dom: await load('core/dom.js'), step: await load('components/two-factor-step.js'), tryIt: await load('components/demo-try.js') };
}

const walk = (node, out = []) => {
  if (node && typeof node === 'object') {
    out.push(node);
    for (const child of node.children || []) walk(child, out);
  }
  return out;
};

async function pageChecks({ check, root }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-demo2fa-page-'));
  try {
    const m = await loadComponents(root, dir);
    const form = () => m.dom.h('form', {});

    await check('demo two-step: the sign-in code step shows the pass (demo) button only when the server offers it, and the button signs in', async () => {
      const plain = form();
      m.step.showCodeStep(plain, { onDone() {} });
      assert.ok(!walk(plain.replacedBy).some((n) => n.props.id === 'tf-demo-pass'), 'no pass button without demoPass');
      const offered = form();
      const done = [];
      m.step.showCodeStep(offered, { onDone: (home) => done.push(home), demoPass: true });
      const button = walk(offered.replacedBy).find((n) => n.props.id === 'tf-demo-pass');
      assert.ok(button, 'the pass button');
      assert.deepEqual(button.children, ['twofactor.demoPass']);
      assert.ok(walk(offered.replacedBy).some((n) => n.props.id === 'tf-demo-hint'), 'with its hint');
      m.api.calls.length = 0;
      m.api.answerWith(async () => ({ user: { studentId: 'staff-001' }, home: '/staff' }));
      await button.props.onclick();
      assert.deepEqual(m.api.calls.map(([url, o]) => [url, o.method]), [['/auth/2fa/demo-pass', 'POST']]);
      assert.deepEqual(done, ['/staff']);
      m.api.answerWith(async () => { throw Object.assign(new Error('expired'), { code: 'two_factor_expired' }); });
      await button.props.onclick();
      assert.equal(button.disabled, true, 'a used-up step disables the button');
    });

    await check('demo two-step: a try button answered with the second step hands it to the sign-in page instead of going home', async () => {
      const kept = Object.getOwnPropertyDescriptor(globalThis, 'document');
      const page = [];
      Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: { body: { append: (node) => { node.showModal = () => { node.open = true; }; node.close = () => { node.open = false; node.listeners.close(); }; page.push(node); } } } });
      try {
        const seen = { done: [], step: [] };
        const handlers = { onDone: (home) => seen.done.push(home), onTwoFactor: (res) => seen.step.push(res) };
        for (const branding of [null, {}, { siteMode: 'real', demoTry: ['student'] }, { siteMode: 'demo', demoTry: [] }]) assert.equal(m.tryIt.demoTry(branding, handlers), null, 'only a demo site offers accounts');
        const open = m.tryIt.demoTry({ siteMode: 'demo', demoTry: ['student', 'staff'] }, handlers);
        assert.equal(page.length, 0, 'nothing is on the page until it is asked for');
        const dialog = open();
        assert.equal(dialog.open, true);
        const [student, staff] = walk(dialog).find((n) => n.props.id === 'demo-try-buttons').children;
        const error = walk(dialog).find((n) => n.props.role === 'alert');
        m.api.answerWith(async (url) => (url === '/auth/demo/staff' ? { twoFactor: true, demoPass: true } : { user: {}, home: '/home' }));
        await student.props.onclick({ currentTarget: student });
        assert.deepEqual(seen.done, ['/home']);
        assert.equal(error.hidden, true);
        await staff.props.onclick({ currentTarget: staff });
        assert.deepEqual(seen.step, [{ twoFactor: true, demoPass: true }]);
        assert.equal(dialog.open, false, 'the window makes room for the code step');
        assert.equal(dialog.removed, true);
        m.api.answerWith(async () => { throw Object.assign(new Error('x'), { code: 'too_many_attempts' }); });
        const again = open();
        const button = walk(again).find((n) => n.props.id === 'demo-try-buttons').children[0];
        await button.props.onclick({ currentTarget: button });
        const said = walk(again).find((n) => n.props.role === 'alert');
        assert.deepEqual([said.hidden, said.textContent, again.open], [false, 'too_many_attempts', true], 'a problem is said in the window');
      } finally {
        if (kept) Object.defineProperty(globalThis, 'document', kept);
        else delete globalThis.document;
      }
    });

    await check('demo try window: before an account is chosen it says that the site is only an example, and where the documents are published that choosing one accepts the terms, with links to the terms and the privacy notice', async () => {
      const kept = Object.getOwnPropertyDescriptor(globalThis, 'document');
      Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: { body: { append: (node) => { node.showModal = () => {}; node.close = () => {}; } } } });
      const words = (node) => (node.children || []).flatMap((child) => (typeof child === 'string' ? [child] : words(child)));
      const show = (features) => {
        const nodes = walk(m.tryIt.demoTry({ siteMode: 'demo', demoTry: ['student', 'staff'], ...(features ? { features } : {}) }, { onDone() {} })());
        const at = (id) => nodes.findIndex((n) => n.props.id === id);
        return { nodes, at, note: nodes[at('demo-try-note')] };
      };
      try {
        const open = show(['signin', 'privacy']);
        assert.ok(open.note, 'the window has a warning');
        assert.deepEqual(words(open.note), ['sitemode.try.note', 'sitemode.try.accept', 'legal.terms.link', 'privacy.public.link']);
        assert.deepEqual(walk(open.note).filter((n) => n.tag === 'a').map((n) => n.props.href), ['/terms', '/privacy-notice']);
        assert.ok(open.at('demo-try-note') < open.at('demo-try-buttons'), 'it stands before the accounts');
        const dialog = open.nodes[0];
        assert.ok(dialog.props['aria-describedby'].split(' ').includes('demo-try-note'), 'it is read aloud with the window');
        assert.deepEqual(open.nodes[open.at('demo-try-buttons')].children.map((b) => Boolean(b.props.autofocus)), [true, false, false], 'the keyboard starts on the first account, not on a link');
        for (const features of [['signin'], null]) assert.deepEqual(words(show(features).note), ['sitemode.try.note'], 'without published documents there is nothing to accept and no link');
      } finally {
        if (kept) Object.defineProperty(globalThis, 'document', kept);
        else delete globalThis.document;
      }
      for (const lang of ['th', 'en']) {
        const dict = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
        const [example, risk] = lang === 'th' ? [/เพียงตัวอย่าง.*ห้ามใส่ข้อมูลจริง/, /รับความเสี่ยงเอง/] : [/only an example.*Do not enter real data/, /at your own risk/];
        assert.match(dict['sitemode.try.note'], example, lang);
        for (const key of ['sitemode.try.note', 'sitemode.banner']) assert.match(dict[key], risk, `${lang} ${key}`);
      }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function jarClient(base) {
  const jar = new Map();
  async function call(method, url, { body, address = '' } = {}) {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        Origin: base,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(address ? { 'X-Forwarded-For': address } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (v && !/Max-Age=0/i.test(line)) jar.set(k, v);
      else jar.delete(k);
    }
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
  }
  const session = () => [...jar.keys()].some((k) => /sid$/.test(k));
  return { call, session, clear: () => jar.clear() };
}

async function serverChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-demo2fa-'));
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
  fs.writeFileSync(path.join(d.private, 'site-mode.json'), `${JSON.stringify({ mode: 'demo' })}\n`);
  const port = await testPort(process.env.SCX_DEMO2FA_PORT, 'SCX_DEMO2FA_PORT');
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    SCX_PRIVATE_DIR: d.private, SCX_UPLOAD_DIR: d.uploads, SCX_SITE_DIR: d.site, SCX_FORMS_DIR: d.forms, SCX_BACKUP_DIR: d.backups,
    PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1', NODE_ENV: 'development',
    SCX_JSON_FILE: d.json, SCX_SEED_FILE: SAMPLE_SEED, SCX_TWO_FACTOR_ROLES: 'admin,staff', SCX_SMTP_URL: '',
    SCX_SITE_MODE_LOCK: '', SCX_DEMO_DB_URL: '', SCX_TRUST_PROXY: 'true', SCX_JOBS: '0',
  };
  let log = '';
  let server = null;
  const startServer = async (lock) => {
    if (server) {
      server.kill();
      await new Promise((r) => (server.exitCode !== null ? r() : server.once('exit', r)));
    }
    env.SCX_SITE_MODE_LOCK = lock;
    log = '';
    server = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stdout.on('data', (x) => { log += x; });
    server.stderr.on('data', (x) => { log += x; });
    await waitForServer(server, port, () => log);
  };
  const { call, session, clear } = jarClient(base);
  const waitSite = async (want) => {
    for (let i = 0; i < 600; i++) {
      const r = await call('GET', '/api/branding').catch(() => ({ status: 0 }));
      if (r.status === 200 && (r.data.siteMode === 'demo') === (want === 'demo')) return r.data;
      await sleep(200);
    }
    throw new Error(`the site did not open as ${want}:\n${log.slice(-1500)}`);
  };
  let address = 0;
  const from = () => `198.18.20.${(address += 1)}`;
  const login = (identifier, password) => {
    clear();
    return call('POST', '/api/auth/login', { body: { identifier, password }, address: from() });
  };
  const quickTry = (who) => {
    clear();
    return call('POST', `/api/auth/demo/${who}`, { body: {}, address: from() });
  };
  try {
    await startServer('');
    await waitSite('demo');

    await check('demo two-step: a demo opened from the web, not locked by SCX_SITE_MODE_LOCK, signs sample accounts in as before and has no pass route', async () => {
      const admin = await login('admin', 'scholaryx-admin');
      assert.equal(admin.status, 200, JSON.stringify(admin.data));
      assert.equal(admin.data.demoPass, undefined);
      assert.equal(admin.data.twoFactor, undefined);
      assert.equal(admin.data.user.studentId, 'admin');
      assert.equal((await call('POST', '/api/auth/2fa/demo-pass', { body: {} })).status, 404);
      const staff = await quickTry('staff');
      assert.equal(staff.status, 200, JSON.stringify(staff.data));
      assert.equal(staff.data.demoPass, undefined);
      assert.equal(staff.data.user.studentId, 'staff-001');
    });

    await startServer('demo');
    await waitSite('demo');

    await check('demo two-step: on a demo locked by SCX_SITE_MODE_LOCK the sample admin signing in with the password is asked for the second step, with the pass button, and gets no session until it is pressed', async () => {
      const r = await login('admin', 'scholaryx-admin');
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(r.data, { twoFactor: true, demoPass: true });
      assert.equal(session(), false, 'no session yet');
      assert.equal((await call('GET', '/api/me')).status, 401);
      const passed = await call('POST', '/api/auth/2fa/demo-pass', { body: {} });
      assert.equal(passed.status, 200, JSON.stringify(passed.data));
      assert.equal(passed.data.user.studentId, 'admin');
      assert.equal(session(), true, 'a session after the pass button');
      const me = await call('GET', '/api/me');
      assert.equal(me.status, 200, JSON.stringify(me.data));
      assert.equal(me.data.user.studentId, 'admin');
      assert.equal(me.data.demoAccount, true);
      assert.equal(me.data.needsTwoFactorSetup, false, 'not sent to set up an authenticator app');
      const again = await call('POST', '/api/auth/2fa/demo-pass', { body: {} });
      assert.deepEqual([again.status, again.data.error], [401, 'two_factor_expired'], 'the step was used up');
    });

    await check('demo two-step: on the locked demo the pass route with no sign-in waiting is refused', async () => {
      clear();
      const r = await call('POST', '/api/auth/2fa/demo-pass', { body: {} });
      assert.deepEqual([r.status, r.data.error], [401, 'two_factor_expired']);
      assert.equal(session(), false);
    });

    await check('demo two-step: on the locked demo the staff and teacher try buttons (roles that need two-step in the sample data) ask for the second step too, the student button signs in at once', async () => {
      for (const [who, id, home] of [['staff', 'staff-001', '/staff'], ['teacher', 'teacher-001', '/teacher']]) {
        const r = await quickTry(who);
        assert.equal(r.status, 200, JSON.stringify(r.data));
        assert.deepEqual(r.data, { twoFactor: true, demoPass: true }, who);
        assert.equal(session(), false, who);
        assert.equal((await call('GET', '/api/me')).status, 401, who);
        const passed = await call('POST', '/api/auth/2fa/demo-pass', { body: {} });
        assert.equal(passed.status, 200, JSON.stringify(passed.data));
        assert.equal(passed.data.user.studentId, id);
        assert.equal(passed.data.home, home);
        assert.equal((await call('GET', '/api/me')).data.user.studentId, id);
      }
      const tryStudent = await quickTry('student');
      assert.equal(tryStudent.status, 200, JSON.stringify(tryStudent.data));
      assert.equal(tryStudent.data.twoFactor, undefined);
      assert.equal(tryStudent.data.user.studentId, '64000001');
      assert.equal(session(), true);
      const student = await login('64000001', 'scholaryx-demo');
      assert.equal(student.data.twoFactor, undefined);
      assert.equal(student.data.user.studentId, '64000001');
      const staffLogin = await login('staff-001', 'scholaryx-staff');
      assert.deepEqual(staffLogin.data, { twoFactor: true, demoPass: true }, 'the staff password asks for the step too');
    });

    await check('demo news: the sample staff member still reads announcements but is not offered "Manage news", which a demo keeps locked', async () => {
      const { menuFor } = await import(pathToFileURL(path.join(root, 'public', 'js', 'core', 'menus.js')).href);
      assert.equal((await quickTry('staff')).status, 200);
      assert.equal((await call('POST', '/api/auth/2fa/demo-pass', { body: {}, address: from() })).status, 200);
      const me = await call('GET', '/api/me');
      assert.equal(me.status, 200, JSON.stringify(me.data));
      const items = menuFor(me.data).items.map((x) => x.id);
      assert.ok(items.includes('staff-requests') && items.includes('announcements'), items.join(' '));
      assert.ok(!items.includes('staff-news'), 'no entry for a page that cannot be used');
      assert.equal(me.data.announcements.read, true);
      assert.equal(me.data.announcements.post, false, 'the news tab of the staff page follows this');
      const refused = await call('GET', '/api/staff/announcements');
      assert.deepEqual([refused.status, refused.data.error], [403, 'demo_locked'], 'the route itself stays locked');
    });

    await check('demo try buttons: sixty people behind one address get in within ten minutes, the step after the button included, and the next one waits', async () => {
      const address = '198.18.21.1';
      const press = () => {
        clear();
        return call('POST', '/api/auth/demo/staff', { body: {}, address });
      };
      for (let i = 1; i <= 60; i++) {
        const r = await press();
        assert.equal(r.status, 200, `press ${i}: ${JSON.stringify(r.data)}`);
        const passed = await call('POST', '/api/auth/2fa/demo-pass', { body: {}, address });
        assert.equal(passed.status, 200, `step ${i}: ${JSON.stringify(passed.data)}`);
      }
      const over = await press();
      assert.deepEqual([over.status, over.data.error], [429, 'too_many_attempts']);
      assert.equal((await quickTry('student')).status, 200, 'another address is not held up');
    });

    await startServer('real');
    await waitSite('real');

    await check('demo two-step: on the real site the pass route is not there (404) and no sign-in offers it', async () => {
      clear();
      const first = await call('POST', '/api/auth/2fa/demo-pass', { body: {} });
      assert.equal(first.status, 404, JSON.stringify(first.data));
      const r = await login('admin', 'scholaryx-admin');
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.demoPass, undefined);
      assert.equal(r.data.twoFactor, undefined);
      clear();
      assert.equal((await call('POST', '/api/auth/2fa/demo-pass', { body: {} })).status, 404);
      assert.equal((await quickTry('staff')).status, 404);
    });
  } finally {
    if (server) {
      server.kill();
      await new Promise((r) => (server.exitCode !== null ? r() : server.once('exit', r)));
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function demoTwoFactorChecks({ check, root }) {
  await unitChecks({ check, root });
  await pageChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { demoTwoFactorChecks };
