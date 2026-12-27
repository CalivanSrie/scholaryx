'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED } = require('../lib/fixtures');
const { createFeatures, FEATURES, GROUPS, SWITCHABLE, validSpec, FeatureError } = require('../../server/lib/features');
const P = require('../../server/lib/permissions');
const { createAccess } = require('../../server/lib/access');
const { createMailNotices } = require('../../server/lib/mail-notices');

const PASSWORD = { admin: 'scholaryx-admin' };
const ACCOUNTS = {
  student: ['64000001', 'scholaryx-demo'],
  teacher: ['teacher-001', 'scholaryx-teacher'],
  staff: ['staff-001', 'scholaryx-staff'],
  admin: ['admin', PASSWORD.admin],
};
const LOCKED = 'avatars';
const CORE = ['accounts', 'signin', 'admin', 'twoFactor', 'workflow', 'imports', 'docgen'];

const clone = (v) => JSON.parse(JSON.stringify(v));
function merge(a, b) {
  const out = clone(a);
  for (const [k, v] of Object.entries(b || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k]) ? merge(out[k], v) : clone(v);
  }
  return out;
}
function fakeSettings(base = {}, overrides = {}) {
  let view = (m) => m;
  let saved = clone(overrides);
  return {
    get: () => view(merge(base, saved)),
    getOverrides: () => clone(saved),
    saveOverrides: (next) => { saved = clone(next); },
    useView: (fn) => { view = fn; },
  };
}

async function importModule(file) {
  const src = fs.readFileSync(file, 'utf8');
  return import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
}

const SYSTEMS = {
  requests: { probe: ['student', '/api/requests'], page: ['student', '/status'], keep: ['student', '/api/requests'], menu: ['student', '/status'] },
  signatures: { probe: ['teacher', '/api/teacher/requests'], page: ['teacher', '/sign'], keep: ['teacher', '/api/teacher/requests'], menu: ['teacher', '/sign'] },
  verify: { probe: ['anon', '/verify'], page: ['anon', '/verify'] },
  documents: { probe: ['student', (fx) => `/api/items/${encodeURIComponent(fx.itemId)}/download`], keep: ['student', '/api/items', (d) => d.items.map((i) => [i.id, i.hasFile])] },
  announcements: { probe: ['student', '/api/announcements'], keep: ['student', '/api/announcements'], menu: ['staff', '/staff#news'] },
  notifications: { probe: ['student', '/api/notifications'] },
  timetable: { probe: ['admin', '/api/admin/timetable'], keep: ['admin', '/api/admin/timetable'], menu: ['admin', '/console#timetable'], tab: 'timetable' },
  avatars: { probe: ['student', '/api/me/avatar'] },
  passkey: { probe: ['student', '/api/passkeys'], keep: ['student', '/api/passkeys'] },
  sso: { probe: ['anon', '/api/auth/sso'] },
  dirSync: { probe: ['admin', '/api/admin/dirsync'], startsOff: true, tab: 'dirsync' },
  app: { probe: ['app', '/api/branding'], page: ['app', '/login'], offStatus: 403 },
  website: { probe: ['admin', '/api/site'], page: ['anon', '/edu/'], keep: ['admin', '/api/site'], menu: ['admin', '/site'] },
  facultySites: { probe: ['admin', '/api/site/faculties'], page: ['anon', '/units'], keep: ['admin', '/api/site/faculties'], menu: ['staff', '/site'] },
  messages: { probe: ['admin', '/api/site/messages'], page: ['anon', '/contact'], keep: ['admin', '/api/site/messages'] },
  landing: { probe: ['anon', '/api/landing'], page: ['anon', '/'], pageOff: 302, keep: ['admin', '/api/admin/landing'], tab: 'landing' },
  translator: { probe: ['admin', '/api/admin/translate/missing'], tab: 'translations', startsOff: true },
  signInStats: { probe: ['student', '/api/me/sign-ins'], page: ['student', '/sign-ins'], keep: ['student', '/api/me/sign-ins'] },
  academics: { probe: ['student', '/api/academics/mine'], page: ['student', '/academics'], keep: ['student', '/api/academics/mine'], menu: ['student', '/academics'] },
  studentRecords: { probe: ['student', '/api/records/me'], page: ['student', '/record'], keep: ['student', '/api/records/me'], menu: ['student', '/record'] },
  grades: { probe: ['student', '/api/grades/me'], keep: ['student', '/api/grades/me'] },
  registration: { probe: ['student', '/api/registration/me'], page: ['student', '/registration'], menu: ['student', '/registration#register'] },
  examTimetable: { probe: ['student', '/api/exams/me'], keep: ['student', '/api/exams/me'] },
  assistance: { probe: ['student', '/api/assistance/me'], page: ['student', '/assistance'], keep: ['student', '/api/assistance/me'], menu: ['student', '/assistance'] },
  absences: { probe: ['student', '/api/absences/me'], page: ['student', '/absences'], keep: ['student', '/api/absences/me'], menu: ['student', '/absences'] },
  graduation: { probe: ['student', '/api/graduation/me'], page: ['student', '/graduation'], keep: ['student', '/api/graduation/me'], menu: ['student', '/graduation'] },
  academicStanding: { probe: ['student', '/api/standing/me'], page: ['student', '/standing'], keep: ['student', '/api/standing/me'] },
  competency: { probe: ['student', '/api/competency/me'], page: ['student', '/competency'], keep: ['student', '/api/competency/me'], menu: ['student', '/competency'] },
  classLists: { probe: ['student', '/api/class-lists/filters'] },
  creditTransfer: { probe: ['student', '/api/transfer/me'], keep: ['student', '/api/transfer/me'] },
  thesis: { probe: ['student', '/api/thesis/me'], keep: ['student', '/api/thesis/me'] },
  integrity: { probe: ['student', '/api/integrity/me'], keep: ['student', '/api/integrity/me'] },
  attendance: { probe: ['student', '/api/attendance/me'], page: ['student', '/attendance'], keep: ['student', '/api/attendance/me'] },
  assignments: { probe: ['student', '/api/assignments/me'], page: ['student', '/assignments'], keep: ['student', '/api/assignments/me'] },
  evaluation: { probe: ['student', '/api/evaluation/me'], page: ['student', '/evaluation'], keep: ['student', '/api/evaluation/me'] },
  advisors: { probe: ['student', '/api/advisors/me'], page: ['student', '/advisor'], keep: ['student', '/api/advisors/me'] },
  feedback: { probe: ['student', '/api/feedback/options'], page: ['student', '/feedback-send'], keep: ['student', '/api/feedback/me'], menu: ['student', '/feedback-send'] },
  issues: { probe: ['student', '/api/issues/me'], page: ['student', '/issues'], keep: ['student', '/api/issues/me'], menu: ['student', '/issues'] },
  bookings: { probe: ['student', '/api/bookings/me'], page: ['student', '/bookings'], keep: ['student', '/api/bookings/me'] },
  fees: { pending: 'T1' },
  scholarships: { pending: 'T2' },
  activities: { probe: ['student', '/api/activities/me'], page: ['student', '/activities'], keep: ['student', '/api/activities/me'], menu: ['student', '/activities'] },
  internships: { pending: 'T4' },
  calendarFeeds: { probe: ['student', '/api/calendar/feeds'], page: ['student', '/calendar-links'], keep: ['student', '/api/calendar/feeds'], menu: ['student', '/calendar-links'] },
  dataQuality: { probe: ['admin', '/api/quality'], page: ['admin', '/data-quality'], menu: ['admin', '/data-quality'] },
  systemHealth: { probe: ['admin', '/api/admin/health'], page: ['admin', '/system-health'], menu: ['admin', '/system-health'] },
  execDashboard: { probe: ['admin', '/api/dashboard/settings'], page: ['admin', '/dashboard'], menu: ['admin', '/dashboard'] },
  accessLog: { probe: ['student', '/api/privacy/views'], page: ['student', '/privacy'], pageOff: 200, keep: ['student', '/api/privacy/views'] },
  privacy: { probe: ['student', '/api/privacy/me'], page: ['anon', '/privacy-notice'], keep: ['student', '/api/privacy/me', (d) => ({ purposes: d.purposes, requests: d.requests, history: d.history })] },
  dataExport: { probe: ['teacher', '/api/data-export/me'], keep: ['teacher', '/api/data-export/me'] },
  retention: { probe: ['student', '/api/retention/kinds'], keep: ['student', '/api/retention/kinds'] },
  statsExport: { probe: ['student', '/api/stats/templates'], page: ['student', '/stats-export'] },
  integrations: { probe: ['admin', '/api/admin/integrations/settings'], page: ['admin', '/integrations'], startsOff: true },
  backups: { probe: ['admin', '/api/admin/backups'], page: ['admin', '/backups'], menu: ['admin', '/backups'] },
  admissions: { pending: 'S11-T1' },
};

async function unitChecks({ check, root }) {
  await check('features: every system is listed once with a group, names and descriptions in both languages, and real dependencies', async () => {
    const keys = FEATURES.map((f) => f.key);
    assert.equal(new Set(keys).size, keys.length);
    for (const f of FEATURES) {
      assert.ok(GROUPS.includes(f.group), f.key);
      for (const part of ['name', 'description']) for (const lang of ['en', 'th']) assert.ok(f[part][lang], `${f.key} ${part}.${lang}`);
      for (const r of f.requires) assert.ok(keys.includes(r) && r !== f.key, `${f.key} requires ${r}`);
    }
    assert.deepEqual(FEATURES.filter((f) => f.core).map((f) => f.key).sort(), [...CORE].sort());
    assert.deepEqual(FEATURES.filter((f) => !f.defaultOn).map((f) => f.key), ['sso', 'translator', 'dirSync', 'integrations', 'admissions']);
    assert.deepEqual(Object.keys(SYSTEMS).sort(), [...SWITCHABLE].sort(), 'this check covers every system that can be switched off');
    for (const p of P.PERMISSIONS) assert.ok(validSpec(p.feature) && p.feature !== 'core', `${p.key} belongs to a system`);
  });

  await check('features: env SCX_FEATURES_OFF wins over the settings, which win over the default', async () => {
    const settings = fakeSettings({}, { features: { timetable: false, sso: true, passkey: true } });
    const f = createFeatures({ settings, env: { SCX_FEATURES_OFF: 'passkey, bogus,accounts' } });
    assert.equal(f.on('timetable'), false, 'settings over the default');
    assert.equal(f.on('sso'), true, 'settings over the default (off)');
    assert.equal(f.on('passkey'), false, 'env over the settings');
    assert.equal(f.locked('passkey'), true);
    assert.equal(f.on('accounts'), true, 'a core system cannot be forced off');
    assert.equal(f.on('requests'), true);
    assert.equal(createFeatures({ settings: fakeSettings(), env: {} }).on('sso'), false);
    const state = f.state().find((x) => x.key === 'passkey');
    assert.deepEqual([state.switch, state.on, state.locked], [false, false, true]);
    assert.throws(() => f.plan({ passkey: true }), (e) => e instanceof FeatureError && e.code === 'feature_locked');
    assert.deepEqual(f.plan({ passkey: false }).turnedOff, [], 'a locked system is already off');
    for (const bad of [{ accounts: false }, { nothing: true }, { requests: 'no' }, {}, null, []]) {
      assert.throws(() => f.plan(bad), (e) => e instanceof FeatureError && e.code === 'invalid_fields', JSON.stringify(bad));
    }
  });

  await check('features: a system whose dependency is off is off too, and its own switch is kept for when it comes back', async () => {
    const settings = fakeSettings();
    const f = createFeatures({ settings, env: {} });
    const p = f.plan({ requests: false });
    assert.deepEqual(p.turnedOff.sort(), ['requests', 'signatures', 'verify']);
    assert.deepEqual(p.followed.sort(), ['signatures', 'verify']);
    f.save({ requests: false });
    assert.deepEqual(settings.getOverrides().features, { requests: false }, 'only the switch that was changed is written');
    assert.equal(f.on('signatures'), false);
    const sig = f.state().find((x) => x.key === 'signatures');
    assert.deepEqual([sig.switch, sig.on], [true, false]);
    assert.ok(!f.list().includes('verify'));
    f.save({ requests: true });
    assert.ok(['requests', 'signatures', 'verify'].every((k) => f.on(k)), 'all back');
    f.save({ website: false });
    assert.ok(!f.on('facultySites') && !f.on('messages'));
    f.save({ website: true });
    assert.ok(f.on('facultySites') && f.on('messages'));
  });

  await check('features: the old switches move over once, are not moved again, and the old paths keep following the new switches', async () => {
    const base = { landing: { enabled: true }, sitePages: { enabled: true }, auth: { passkey: { enabled: true }, sso: { enabled: false } } };
    const settings = fakeSettings(base, { landing: { enabled: false }, sitePages: { enabled: false }, auth: { passkey: { enabled: false }, sso: { enabled: true } } });
    const f = createFeatures({ settings, env: {} });
    assert.deepEqual(f.start(), { landing: false, website: false, passkey: false, sso: true });
    assert.deepEqual(settings.getOverrides().features, { landing: false, website: false, passkey: false, sso: true });
    assert.equal(settings.get().landing.enabled, false);
    assert.equal(settings.get().auth.sso.enabled, true);
    f.save({ landing: true, sso: false });
    assert.equal(settings.get().landing.enabled, true, 'the old path follows the new switch');
    assert.equal(settings.get().auth.sso.enabled, false);
    assert.deepEqual(createFeatures({ settings, env: {} }).start(), {}, 'nothing is moved a second time');
    assert.equal(createFeatures({ settings, env: {} }).on('landing'), true);
    const kept = fakeSettings(base, { landing: { enabled: false }, features: { landing: true } });
    assert.deepEqual(createFeatures({ settings: kept, env: {} }).start(), {}, 'a saved switch is not overwritten by an old one');
    assert.equal(kept.get().landing.enabled, true);
    const plain = fakeSettings(base);
    assert.deepEqual(createFeatures({ settings: plain, env: {} }).start(), {}, 'the defaults are not written');
    const forced = fakeSettings(base);
    const f2 = createFeatures({ settings: forced, env: { SCX_FEATURES_OFF: 'website' } });
    f2.start();
    assert.equal(forced.get().sitePages.enabled, false, 'forced off shows in the old path too');
  });

  await check('features: access.can() and the permissions list leave out a system that is off; the roles keep them', async () => {
    let saved = {};
    const f = createFeatures({ settings: { get: () => saved }, env: {} });
    const access = createAccess({}, { features: f });
    const student = { id: 's', role: 'student', active: true };
    assert.equal(access.can(student, 'requests.own'), true);
    saved = { features: { requests: false } };
    assert.equal(access.can(student, 'requests.own'), false);
    assert.deepEqual(access.permissions(student), []);
    assert.deepEqual(access.heldPermissions(student), ['requests.own']);
    assert.equal(access.can({ id: 'a', role: 'admin', active: true }, 'admin.settings'), true);
  });

  await check('features: emails of a system that is off are not sent', async () => {
    let saved = { features: { requests: false, website: false } };
    const f = createFeatures({ settings: { get: () => saved }, env: {} });
    const sent = [];
    const notices = createMailNotices({ mailer: { enabled: true, send: (m) => sent.push(m) }, settings: { get: () => ({ site: {} }), audit() {} }, branding: {}, features: f });
    const r = { student: { email: 'student@example.edu', name: 'Student' }, reference: 'SCX-1', item: { title: { th: 'เอกสาร', en: 'Document' } } };
    notices.statusChanged(r, 'approved', '', null);
    notices.messageToStudent(r, null);
    notices.askedToSign({ email: 'teacher@example.edu', name: 'Teacher' }, r, null);
    notices.newMessage('office@example.edu', { kind: 'contact' });
    assert.equal(sent.length, 0);
    saved = {};
    notices.statusChanged(r, 'approved', '', null);
    notices.newMessage('office@example.edu', { kind: 'contact' });
    assert.equal(sent.length, 2);
  });

  await check('features: the menus and the back-office tabs name the system each item belongs to', async () => {
    const { menuFor } = await importModule(path.join(root, 'public', 'js', 'core', 'menus.js'));
    const { ADMIN_TABS } = await importModule(path.join(root, 'public', 'js', 'core', 'features.js'));
    const me = { permissions: ['requests.own', 'staff.requests', 'staff.content', 'faculty.site', 'sign.requests'], siteOn: true, teaches: true };
    const all = menuFor(me).items.map((i) => i.href);
    const without = menuFor(me, { featureOn: (k) => (Array.isArray(k) ? k : [k]).some((x) => x !== 'announcements') }).items.map((i) => i.href);
    assert.ok(all.includes('/staff#news') && !without.includes('/staff#news'));
    const html = fs.readFileSync(path.join(root, 'views', 'admin.html'), 'utf8');
    for (const [feature, views] of Object.entries(ADMIN_TABS)) {
      assert.ok(SWITCHABLE.includes(feature), feature);
      for (const view of views) {
        assert.match(html, new RegExp(`<a href="#${view}" data-view="${view}"`), `${view} tab`);
        assert.match(html, new RegExp(`data-group="${view}"`), `${view} section`);
      }
    }
    assert.match(html, /<a href="#systems" data-view="systems" data-i18n="features\.tab"><\/a>/);
  });

  await check('features: with notifications off the bell is gone but the Approvals menu item still appears', async () => {
    const run = ({ off = [], me = { user: {}, permissions: [] } } = {}) => renderNavStub(root, { off, me, summary: { waiting: 2, mine: 0, mineTotal: 0 } });
    const quiet = await run({ off: ['notifications'] });
    assert.equal(quiet.bells, 0, 'no bell while notifications are off');
    assert.deepEqual(quiet.calls, ['/workflow/summary']);
    assert.ok(quiet.hrefs.includes('/inbox'), 'the Approvals item is in the menu');
    const loud = await run();
    assert.equal(loud.bells, 1);
    assert.ok(loud.hrefs.includes('/inbox'));
    assert.ok(loud.texts.includes(`© ${require('../../server/lib/credit').creditYears()} Scholaryx · Powered by `), 'the menu credit carries the copyright years');
    const locked = await run({ me: { user: { mustChangePassword: true }, permissions: [] } });
    assert.deepEqual([locked.calls, locked.bells, locked.hrefs.includes('/inbox')], [[], 0, false], 'nothing before the password is changed');
    const setup = await run({ me: { user: {}, permissions: [], needsTwoFactorSetup: true } });
    assert.deepEqual([setup.calls, setup.bells], [[], 0], 'nothing before two-step sign-in is set up');
  });
}

async function renderNavStub(root, { off, me, summary }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-nav-'));
  const stubs = {
    'core/dom.js': 'export const h = (tag, attrs, ...kids) => ({ tag, attrs: attrs || {}, kids: kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false), addEventListener() {}, setAttribute() {}, querySelector() { return null; } });\nexport const icon = (name) => ({ tag: "icon", attrs: { name }, kids: [] });\n',
    'core/i18n.js': 'export const t = (k) => k;\n',
    'core/brand.js': 'export const wordmark = () => "W";\nexport const institutionName = () => "U";\n',
    'core/api.js': 'export const api = (url) => { globalThis.__scxNav.calls.push(url); return Promise.resolve(globalThis.__scxNav.summary); };\n',
    'core/app-shell.js': 'export const inApp = false;\nexport const opensInApp = () => true;\nexport const stopPhoneNotices = async () => {};\n',
    'core/features.js': 'export const featureOn = (k) => !globalThis.__scxNav.off.includes(k);\n',
    'core/menus.js': 'export const menuFor = (me, o) => { const items = [{ href: "/home", icon: "home", label: "nav.home", pages: ["home"] }, ...((o && o.extra) || [])]; return { kind: "student", items, groups: [{ id: "home", label: "menu.group.home", items }] }; };\n',
    'core/credit.js': fs.readFileSync(path.join(root, 'public', 'js', 'core', 'credit.js'), 'utf8'),
    'components/notifications.js': 'export const createBell = () => { globalThis.__scxNav.bells += 1; return { tag: "bell", attrs: {}, kids: [] }; };\n',
  };
  for (const [file, src] of Object.entries(stubs)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  fs.writeFileSync(path.join(dir, 'core', 'nav.js'), fs.readFileSync(path.join(root, 'public', 'js', 'core', 'nav.js'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const nav = { children: [], replaceChildren(...kids) { this.children = kids; }, setAttribute() {}, querySelector() { return null; }, querySelectorAll() { return []; } };
  const stage = {
    __scxNav: { off, summary, calls: [], bells: 0 },
    document: { getElementById: () => nav, querySelector: () => null, body: { append() {} } },
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    location: { hash: '' },
    window: { addEventListener() {} },
  };
  const saved = {};
  for (const [k, v] of Object.entries(stage)) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  try {
    const { renderNav } = await import(pathToFileURL(path.join(dir, 'core', 'nav.js')).href);
    renderNav('home', { logo: '' }, me);
    await new Promise((r) => setTimeout(r, 10));
    const items = [];
    const texts = [];
    const walk = (n) => {
      if (typeof n === 'string') texts.push(n);
      if (!n || typeof n !== 'object') return;
      if (n.attrs && n.attrs.href) items.push(n.attrs.href);
      (n.kids || []).forEach(walk);
    };
    nav.children.forEach(walk);
    return { hrefs: items, texts, calls: [...stage.__scxNav.calls], bells: stage.__scxNav.bells };
  } finally {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function serverChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-features-'));
  const dbFile = path.join(tmp, 'db.json');
  const privateDir = path.join(tmp, 'private');
  const createJson = require('../../server/db/adapters/json');
  await createJson({ file: dbFile, seed: SAMPLE_SEED }, { root });
  fs.mkdirSync(privateDir, { recursive: true });
  require('../lib/fixtures').useSampleConfig(privateDir);
  const appFile = path.join(privateDir, 'config', 'app.json');
  fs.writeFileSync(appFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(appFile, 'utf8')), security: { rateLimits: { api: { perAddress: 6000, perAccount: 6000 } } } }));
  fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({ landing: { enabled: false }, auth: { passkey: { enabled: false } } }));
  const { menuFor } = await importModule(path.join(root, 'public', 'js', 'core', 'menus.js'));

  const port = await testPort(process.env.SCX_FEATURES_PORT, 'SCX_FEATURES_PORT');
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1',
      SCX_JSON_FILE: dbFile, SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
      SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '',
      SCX_FEATURES_OFF: `${LOCKED},bogus`, SCX_SMTP_URL: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  const jars = {};
  const call = async (as, method, url, body) => {
    const headers = { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(url.startsWith('/api/') ? {} : { Accept: 'text/html' }) };
    if (as === 'app') headers['X-Scholaryx-App'] = '1';
    else if (jars[as]) headers.Cookie = jars[as];
    const res = await fetch(base + url, { method, redirect: 'manual', headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=') && as !== 'anon' && as !== 'app') jars[as] = line.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  };
  const get = (as, url) => call(as, 'GET', url);
  const signIn = async (as) => {
    delete jars[as];
    const [identifier, password] = ACCOUNTS[as];
    const r = await call(as, 'POST', '/api/auth/login', { identifier, password });
    assert.equal(r.status, 200, `${as} signs in`);
  };
  const switchTo = async (changes) => {
    const r = await call('admin', 'POST', '/api/admin/features', { changes, password: PASSWORD.admin });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  const stateOf = async (key) => (await get('admin', '/api/admin/features')).data.features.find((f) => f.key === key);
  const branding = async () => (await get('anon', '/api/branding')).data.features;
  const fixtures = {};

  try {
    await waitForServer(server, port, () => log);
    for (const as of Object.keys(ACCOUNTS)) await signIn(as);
    const forms = (await get('student', '/api/items?kind=form&limit=100')).data.items;
    fixtures.itemId = forms.find((i) => i.hasFile).id;

    await check('features (server): old switches were moved to Systems at start-up; an unknown name in SCX_FEATURES_OFF is reported', async () => {
      const saved = JSON.parse(fs.readFileSync(path.join(privateDir, 'settings.json'), 'utf8'));
      assert.deepEqual(saved.features, { landing: false, passkey: false });
      assert.equal((await stateOf('landing')).switch, false);
      assert.equal((await get('anon', '/')).status, 302);
      assert.match(log, /\[features\] SCX_FEATURES_OFF: not a system that can be switched off: bogus/);
      assert.match(log, /\[features\] old switches moved to Admin → Systems: landing off, passkey off/);
      await switchTo({ landing: true, passkey: true });
    });

    await check('features (server): only admins read or change the switches; a change needs the password; core systems have no switch', async () => {
      assert.equal((await get('anon', '/api/admin/features')).status, 401);
      assert.equal((await get('staff', '/api/admin/features')).status, 403);
      assert.equal((await call('staff', 'POST', '/api/admin/features', { changes: { timetable: false }, password: 'scholaryx-staff' })).status, 403);
      const snapshot = (await get('admin', '/api/admin/features')).data;
      assert.deepEqual(snapshot.groups, GROUPS);
      for (const key of CORE) {
        const f = snapshot.features.find((x) => x.key === key);
        assert.deepEqual([f.core, f.on], [true, true], key);
      }
      const noProof = await call('admin', 'POST', '/api/admin/features', { changes: { timetable: false } });
      assert.equal(noProof.status, 403);
      assert.equal(noProof.data.error, 'proof_needed');
      const wrong = await call('admin', 'POST', '/api/admin/features', { changes: { timetable: false }, password: 'not-the-password' });
      assert.equal(wrong.data.error, 'wrong_password');
      for (const changes of [{ accounts: false }, { workflow: false }, { nothing: true }, { timetable: 'off' }]) {
        const r = await call('admin', 'POST', '/api/admin/features', { changes, password: PASSWORD.admin });
        assert.equal(r.status, 400, JSON.stringify(changes));
      }
      assert.equal((await stateOf('timetable')).on, true, 'nothing was changed');
    });

    await check('features (server): a system forced off by SCX_FEATURES_OFF is locked: no switch on, no address, not listed', async () => {
      const f = await stateOf(LOCKED);
      assert.deepEqual([f.locked, f.switch, f.on], [true, false, false]);
      const r = await call('admin', 'POST', '/api/admin/features', { changes: { [LOCKED]: true }, password: PASSWORD.admin });
      assert.equal(r.status, 409);
      assert.equal(r.data.error, 'feature_locked');
      assert.equal((await get('student', SYSTEMS[LOCKED].probe[1])).status, 404);
      assert.equal((await call('student', 'POST', '/api/me/avatar/delete', {})).status, 404);
      assert.equal((await get('student', '/api/me')).data.canSetAvatar, false);
      assert.ok(!(await branding()).includes(LOCKED));
    });

    const probeUrl = (spec) => (typeof spec[1] === 'function' ? spec[1](fixtures) : spec[1]);
    const menuHrefs = async (as) => {
      const list = await branding();
      const me = (await get(as, '/api/me')).data;
      return menuFor(me, { featureOn: (k) => (Array.isArray(k) ? k : [k]).some((x) => list.includes(x)) }).items.map((i) => i.href);
    };
    const permissionsOff = (key, offKeys) => P.PERMISSIONS
      .filter((p) => (Array.isArray(p.feature) ? p.feature : [p.feature]).every((k) => offKeys.includes(k)))
      .map((p) => p.key);

    for (const key of SWITCHABLE.filter((k) => k !== LOCKED && !SYSTEMS[k].pending)) {
      const sys = SYSTEMS[key];
      await check(`features (server): ${key} off → its addresses, pages, menu items, permissions and listing are gone, its data stays; on again → all back`, async () => {
        const offStatus = sys.offStatus || 404;
        if (key === 'sso' || sys.startsOff) await switchTo({ [key]: true });
        const before = (await stateOf(key));
        assert.equal(before.on, true, `${key} starts on`);
        const keep = async () => JSON.stringify((sys.keep[2] || ((d) => d))((await get(sys.keep[0], sys.keep[1])).data));
        const kept = sys.keep ? await keep() : null;
        const onProbe = await get(sys.probe[0], probeUrl(sys.probe));
        assert.notEqual(onProbe.status, 404, `${key} on: ${probeUrl(sys.probe)}`);
        if (sys.menu) assert.ok((await menuHrefs(sys.menu[0])).includes(sys.menu[1]), `${key} on: menu has ${sys.menu[1]}`);

        const wasOff = (await get('admin', '/api/admin/features')).data.features.filter((f) => !f.on && !f.core).map((f) => f.key);
        const result = await switchTo({ [key]: false });
        const off = result.features.filter((f) => !f.on && !f.core).map((f) => f.key);
        assert.ok(off.includes(key));
        const followers = result.features.filter((f) => f.requires.includes(key)).map((f) => f.key);
        for (const k of followers) assert.ok(off.includes(k), `${k} follows ${key}`);

        const probe = await get(sys.probe[0], probeUrl(sys.probe));
        assert.equal(probe.status, offStatus, `${key} off: ${probeUrl(sys.probe)}`);
        if (offStatus === 404 && probe.data && typeof probe.data === 'object') assert.equal(probe.data.error, 'not_found');
        if (sys.page) assert.equal((await get(sys.page[0], sys.page[1])).status, sys.pageOff || offStatus, `${key} off: page ${sys.page[1]}`);
        const listed = await branding();
        for (const k of [key, ...followers]) assert.ok(!listed.includes(k), `${k} not in /api/branding`);
        if (sys.menu) assert.ok(!(await menuHrefs(sys.menu[0])).includes(sys.menu[1]), `${key} off: menu without ${sys.menu[1]}`);
        for (const as of ['student', 'teacher', 'staff', 'admin']) {
          for (const href of await menuHrefs(as)) {
            const page = href.split('#')[0];
            assert.notEqual((await get(as, page)).status, 404, `${key} off: ${as}'s menu leads to ${page}`);
          }
        }
        const hidden = permissionsOff(key, off).filter((p) => !permissionsOff(key, wasOff).includes(p));
        const registry = (await get('admin', '/api/admin/permissions')).data.permissions.map((p) => p.key);
        const roles = (await get('admin', '/api/admin/roles')).data.roles;
        for (const perm of hidden) {
          assert.ok(!registry.includes(perm), `${perm} is not offered in Roles`);
          assert.ok(roles.every((r) => !r.permissions.includes(perm)), `${perm} not shown on any role`);
          for (const as of ['student', 'teacher', 'staff', 'admin']) assert.ok(!(await get(as, '/api/me')).data.permissions.includes(perm), `${as} lacks ${perm}`);
        }
        if (sys.tab) assert.equal((await get('admin', '/api/admin/overview')).data.on[key], false);
        const audit = (await get('admin', '/api/admin/audit')).data.entries.find((e) => e.action === 'features_changed');
        assert.match(audit.name, new RegExp(`\\b${key} off\\b`));
        assert.equal(audit.byName.length > 0, true);

        await switchTo({ [key]: true });
        assert.equal((await stateOf(key)).on, true);
        for (const k of followers.filter((f) => !wasOff.includes(f))) assert.equal((await stateOf(k)).on, true, `${k} back with ${key}`);
        for (const k of followers.filter((f) => wasOff.includes(f))) assert.equal((await stateOf(k)).on, false, `${k} was off before and stays off`);
        assert.notEqual((await get(sys.probe[0], probeUrl(sys.probe))).status, 404, `${key} on again`);
        if (sys.page) assert.notEqual((await get(sys.page[0], sys.page[1])).status, 404);
        if (sys.menu) assert.ok((await menuHrefs(sys.menu[0])).includes(sys.menu[1]));
        if (kept !== null) assert.equal(await keep(), kept, `${key}: data kept`);
        const back = (await get('admin', '/api/admin/permissions')).data.permissions.map((p) => p.key);
        for (const perm of hidden) assert.ok(back.includes(perm), `${perm} back`);
        if (key === 'sso' || sys.startsOff) await switchTo({ [key]: false });
      });
    }

    await check('features (server): the app switched off: pages from the app show a message, the API answers 403 app_disabled, browsers carry on', async () => {
      await switchTo({ app: false });
      const page = await get('app', '/login');
      assert.equal(page.status, 403);
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      assert.ok(page.data.includes(th['features.appOff.title']), 'the page says the app is not open');
      const api = await get('app', '/api/me');
      assert.deepEqual([api.status, api.data.error], [403, 'app_disabled']);
      assert.equal((await get('anon', '/login')).status, 200);
      assert.equal((await get('student', '/api/me')).status, 200);
      await switchTo({ app: true });
      assert.equal((await get('app', '/login')).status, 200);
    });

    await check('features (server): a role edited while a system is off keeps that system\'s permissions for when it is back', async () => {
      await switchTo({ requests: false });
      const student = (await get('admin', '/api/admin/roles')).data.roles.find((r) => r.id === 'student');
      const r = await call('admin', 'POST', '/api/admin/roles/student', { permissions: student.permissions, password: PASSWORD.admin });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      await switchTo({ requests: true });
      const again = (await get('admin', '/api/admin/roles')).data.roles.find((x) => x.id === 'student');
      assert.ok(again.permissions.includes('requests.own'));
      assert.ok((await get('student', '/api/me')).data.permissions.includes('requests.own'));
    });

    await check('features (server): switching off a system others need turns them off without touching their switches', async () => {
      await switchTo({ signatures: false });
      await switchTo({ requests: false });
      const [sig, ver] = [await stateOf('signatures'), await stateOf('verify')];
      assert.deepEqual([sig.switch, sig.on, ver.switch, ver.on], [false, false, true, false]);
      await switchTo({ requests: true });
      assert.equal((await stateOf('verify')).on, true);
      assert.equal((await stateOf('signatures')).on, false, 'still switched off by hand');
      await switchTo({ signatures: true });
      assert.equal((await get('teacher', '/sign')).status, 200);
    });

    await check('features (server): with Requests on and Announcements and the Download list off, staff still manage request items while announcements stay gone', async () => {
      await switchTo({ announcements: false, documents: false });
      try {
        assert.ok((await get('staff', '/api/me')).data.permissions.includes('staff.content'), 'staff keep the permission');
        assert.ok((await get('admin', '/api/admin/permissions')).data.permissions.some((p) => p.key === 'staff.content'), 'Roles still offers it');
        const listed = await get('staff', '/api/staff/items');
        assert.equal(listed.status, 200, JSON.stringify(listed.data));
        const categoryId = listed.data.items.find((i) => i.categoryId).categoryId;
        const made = await call('staff', 'POST', '/api/staff/items', { kind: 'form', categoryId, titleEn: 'Feature switch check', titleTh: 'ตรวจสวิตช์ระบบ' });
        assert.equal(made.status, 201, JSON.stringify(made.data));
        assert.equal((await call('staff', 'POST', `/api/staff/items/${made.data.item.id}/delete`, {})).status, 200);
        assert.equal((await get('staff', '/api/staff/announcements')).status, 404);
        assert.equal((await call('staff', 'POST', '/api/staff/announcements', { titleEn: 'Hidden', titleTh: 'ซ่อน' })).status, 404);
        const hrefs = await menuHrefs('staff');
        assert.ok(hrefs.includes('/staff#items') && !hrefs.includes('/staff#news'), hrefs.join(','));
        assert.equal((await get('staff', '/staff')).status, 200);
        await switchTo({ requests: false });
        assert.ok(!(await get('staff', '/api/me')).data.permissions.includes('staff.content'), 'all three off: gone');
        assert.ok(!(await get('admin', '/api/admin/permissions')).data.permissions.some((p) => p.key === 'staff.content'), 'all three off: not offered in Roles');
        assert.equal((await get('staff', '/api/staff/items')).status, 404);
      } finally {
        await switchTo({ announcements: true, documents: true, requests: true });
      }
    });

    await check('features (server): the bell leaves out request notices with Requests off and signing notices with Signatures off', async () => {
      const teacherId = (await get('teacher', '/api/me')).data.user.id;
      const mine = (await get('student', '/api/requests')).data.requests.map((r) => r.itemId);
      const items = (await get('student', '/api/items?limit=100')).data.items;
      const item = items.find((i) => !mine.includes(i.id) && !(i.fields && i.fields.length));
      const made = await call('student', 'POST', '/api/requests', { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id });
      assert.equal(made.status, 201, JSON.stringify(made.data));
      const id = made.data.request.id;
      assert.equal((await call('staff', 'POST', `/api/staff/requests/${id}/messages`, { text: 'Please check the date' })).status, 200);
      const asked = await call('staff', 'POST', `/api/staff/requests/${id}/signers`, { userId: teacherId, relation: 'staff', reason: 'Feature switch check' });
      assert.equal(asked.status, 200, JSON.stringify(asked.data));
      const kinds = async (as) => new Set((await get(as, '/api/notifications')).data.items.map((n) => n.kind));
      const REQUEST_KINDS = ['message', 'status', 'signed', 'new_request', 'resubmitted', 'student_message'];
      assert.ok((await kinds('student')).has('message'));
      assert.ok((await kinds('staff')).has('new_request'));
      assert.ok((await kinds('teacher')).has('to_sign'));
      await switchTo({ signatures: false });
      try {
        assert.ok(!(await kinds('teacher')).has('to_sign'), 'signatures off: no to_sign');
      } finally {
        await switchTo({ signatures: true });
      }
      assert.equal((await call('teacher', 'POST', `/api/teacher/requests/${id}/sign`, { decision: 'declined', note: 'Not my class' })).status, 200);
      assert.ok((await kinds('student')).has('signed'));
      await switchTo({ signatures: false });
      try {
        assert.ok(!(await kinds('student')).has('signed'), 'signatures off: no signed');
        assert.ok((await kinds('student')).has('message'), 'requests still on');
      } finally {
        await switchTo({ signatures: true });
      }
      await switchTo({ requests: false });
      try {
        for (const as of ['student', 'staff', 'teacher']) {
          const left = await kinds(as);
          for (const k of [...REQUEST_KINDS, 'to_sign']) assert.ok(!left.has(k), `requests off: ${as} has no ${k}`);
        }
      } finally {
        await switchTo({ requests: true });
      }
      assert.ok((await kinds('student')).has('message'), 'back with requests');
      assert.ok((await kinds('student')).has('signed'), 'back with signatures');
      assert.equal((await call('student', 'POST', `/api/requests/${id}/cancel`, {})).status, 200);
    });
  } finally {
    server.kill();
    await new Promise((resolve) => { server.once('exit', resolve); setTimeout(resolve, 3000); });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function featureChecks({ check, root }) {
  await unitChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { featureChecks, SYSTEMS };
