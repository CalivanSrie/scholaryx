// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const read = (root, ...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const PHONE = '@media (max-width: 959.98px) {';

function sandbox(root, copies, stubs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13b-audit-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  for (const [from, to] of Object.entries(copies)) {
    fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
    fs.copyFileSync(path.join(root, from), path.join(dir, to));
  }
  for (const [to, text] of Object.entries(stubs)) {
    fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
    fs.writeFileSync(path.join(dir, to), text);
  }
  return { url: (file) => pathToFileURL(path.join(dir, file)).href, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function block(css, head) {
  const at = css.indexOf(head);
  if (at < 0) return '';
  let depth = 0;
  for (let i = at + head.length - 1; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(at, i + 1);
    }
  }
  return '';
}

async function withServer(root, run) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13b-audit-srv-'));
  const privateDir = path.join(tmp, 'private');
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  useSampleConfig(privateDir);
  fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({ landing: { enabled: true }, sitePages: { enabled: true } }), { mode: 0o600 });
  const port = await testPort(process.env.SCX_S13B_AUDIT_PORT, 'SCX_S13B_AUDIT_PORT');
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED,
    SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'),
    SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_JOBS: '0', SCX_SITE_MODE_LOCK: 'real', NODE_ENV: 'development',
  };
  for (const name of ['SCX_DB_URL', 'SCX_ADMISSIONS_DB_URL', 'SCX_ADMISSIONS_DB_TEST_URL', 'SCX_FEATURES_OFF']) delete env[name];
  let log = '';
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  try {
    await waitForServer(child, port, () => log);
    const sessions = new Map();
    const call = async (method, url, { as = '', body } = {}) => {
      const res = await fetch(base + url, {
        method, redirect: 'manual',
        headers: { Origin: base, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(as && sessions.get(as) ? { Cookie: `scx_sid=${sessions.get(as)}` } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let data = text;
      try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data, text, headers: res.headers };
    };
    const signIn = async (identifier, password) => {
      const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ identifier, password }) });
      const line = res.headers.getSetCookie().find((l) => l.startsWith('scx_sid='));
      assert.ok(line, `${identifier} signs in (${res.status})`);
      sessions.set(identifier, line.split(';')[0].slice('scx_sid='.length));
      return identifier;
    };
    return await run({ base, call, signIn });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGKILL');
      await gone;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function s13bAuditChecks({ check, root }) {
  await check('s13b audit: on phones a tab bar with more than four tabs shows three (the open one always among them) and puts the rest under one "More" button; desktops keep the single pill row', async () => {
    assert.ok(fs.existsSync(path.join(root, 'public', 'js', 'core', 'tab-more.js')), 'core/tab-more.js');
    const box = sandbox(root, { 'public/js/core/tab-more.js': 'core/tab-more.js' }, {
      'core/dom.js': 'export const h = () => ({}); export const icon = () => ({});',
      'core/i18n.js': 'export const t = (k) => k;',
    });
    try {
      const { pickShown, dropOne, PHONE_TABS, PHONE_SHOWN } = await import(box.url('core/tab-more.js'));
      assert.equal(PHONE_TABS, 4);
      assert.equal(PHONE_SHOWN, 3);
      assert.equal(pickShown(7, 0, false), null, 'desktop shows every tab');
      assert.equal(pickShown(4, 3, true), null, 'four tabs fit as a segmented control');
      assert.deepEqual(pickShown(7, 1, true), [0, 1, 2]);
      assert.deepEqual(pickShown(7, -1, true), [0, 1, 2], 'before a tab is picked the first three show');
      assert.deepEqual(pickShown(7, 5, true), [0, 1, 5], 'the open tab takes the third place');
      assert.deepEqual(dropOne([0, 1, 5], 5), [0, 5], 'a row that does not fit gives up its last tab that is not open');
      assert.deepEqual(dropOne([0, 5], 0), [0]);
      assert.equal(dropOne([5], 5), null, 'the open tab always stays');
    } finally {
      box.done();
    }
    const boot = read(root, 'public', 'js', 'core', 'boot.js');
    assert.match(boot, /import \{ setUpTabMore \} from '\.\/tab-more\.js';/);
    assert.match(boot, /\n {2}setUpTabMore\(\);/);
    const src = read(root, 'public', 'js', 'core', 'tab-more.js');
    assert.match(src, /'aria-expanded': 'false', 'aria-controls': id/, 'the More button is a disclosure');
    assert.match(src, /:not\(\[data-sections\]\)/, 'the console sections keep their place in the More sheet');
    const keys = read(root, 'public', 'js', 'core', 'tab-keys.js');
    assert.match(keys, /scx:tablayout/, 'arrow keys reach a tab that sits under More');
    const tabs = read(root, 'public', 'css', 'components', 'tabs.css');
    const phone = block(tabs, PHONE);
    assert.match(phone, /\.topbar \.staff-tabs > \[data-overflow\] \{ display: none; \}/);
    assert.match(tabs, /^\.tab-more \{ display: none; \}$/m, 'no More button on desktops');
    assert.match(tabs, /^\.tab-bar \{ display: contents; \}$/m, 'the desktop row is laid out as before');
    for (const lang of ['th', 'en']) assert.ok(JSON.parse(read(root, 'public', 'i18n', `${lang}.json`))['tabs.more'], `tabs.more (${lang})`);
    const doc = read(root, '..', 'docs', 'UI_STANDARD.md');
    assert.ok(doc.includes('core/tab-more.js') && doc.includes('หน้าที่มีแท็บมากกว่า 4'), 'the rule and its reason are in the UI standard');
  });

  await check('s13b audit: the sign-in and forgotten-password forms ask for a student or staff ID or email, not a student number only, in both languages', () => {
    const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'))['login.identifier'];
    const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'))['login.identifier'];
    assert.match(en, /staff/i);
    assert.match(en, /email/i);
    assert.match(th, /พนักงาน/);
    assert.match(th, /อีเมล/);
    for (const view of ['login.html', 'forgot.html', 'site-mode.html']) assert.match(read(root, 'views', view), /data-i18n="login\.identifier"/, view);
  });

  await check('s13b audit: an English count of one reads in the singular ("1 student", "1 credit"), two or more in the plural, and Thai texts stay as they are', async () => {
    const box = sandbox(root, { 'public/js/core/i18n.js': 'core/i18n.js' }, { 'core/app-shell.js': 'export const appHeaders = () => ({});' });
    try {
      const { t } = await import(box.url('core/i18n.js'));
      assert.equal(t('{n} {n|credit|credits}', { n: 1 }), '1 credit');
      assert.equal(t('{n} {n|credit|credits}', { n: 2 }), '2 credits');
      assert.equal(t('{n} {n|credit|credits}', { n: 0 }), '0 credits');
      assert.equal(t('{count} {count|student still has|students still have} no grade.', { count: '1' }), '1 student still has no grade.');
    } finally {
      box.done();
    }
    const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
    const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));
    for (const key of ['gradestaff.sections.students', 'classlists.total', 'advisors.count.students', 'academics.courses.credits', 'recpage.findCount']) {
      assert.match(en[key], /\{(count|n)\|[a-z ]+\|[a-z ]+\}/, key);
      assert.doesNotMatch(th[key], /\|/, `${key} (th)`);
    }
  });

  await check('s13b audit: a page someone opens with nothing on it for them (no tab of an office page, no class list, thesis or credit transfer of their own) shows the shared "nothing for you on this page" state, not a red refusal or a blank page', async () => {
    const box = sandbox(root, { 'public/js/pages/office-tabs.js': 'pages/office-tabs.js', 'public/js/components/table-cards.js': 'components/table-cards.js' }, {
      'core/dom.js': 'export const h = (tag, attrs = {}, ...kids) => ({ tag, attrs, kids }); export const $ = (sel) => globalThis.els[sel] || null;',
      'core/i18n.js': 'export const t = (k) => k;',
      'core/errors.js': 'export const errorText = (e) => String(e);',
      'core/page-message.js': 'export const tell = () => {};',
      'core/page-load.js': 'export const startWaiting = () => () => {}; export const problemBox = () => ({});',
    });
    const added = [];
    globalThis.els = { '#x-message': { textContent: '', hidden: true, after: (el) => added.push(el) } };
    globalThis.document = { querySelectorAll: () => [], getElementById: () => null };
    globalThis.location = { hash: '' };
    try {
      const { setUpTabs } = await import(box.url('pages/office-tabs.js'));
      await setUpTabs('x', 'page', ['', ''], {})();
      assert.deepEqual(added.map((el) => [el.tag, el.attrs.class, el.attrs.role, el.attrs.id, el.kids[0].kids[0]]), [['div', 'empty', 'status', 'x-none', 'common.nothingHere']], 'the office page with no tab for this person says there is nothing for them');
    } finally {
      box.done();
      delete globalThis.els;
      delete globalThis.document;
      delete globalThis.location;
    }
    const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
    assert.equal(en['common.nothingHere'], en['graduation.none'], 'the same words the app uses elsewhere');
    assert.match(read(root, 'public', 'js', 'components', 'states.js'), /export function nothingHere\(\) \{\n {2}return h\('div', \{ class: 'empty', role: 'status' \}, h\('p', \{\}, t\('common\.nothingHere'\)\)\);/);
    const before = (file, guard, call) => {
      const src = read(root, 'public', 'js', 'pages', file);
      const g = src.indexOf(guard);
      assert.ok(g > 0, `${file}: ${guard}`);
      assert.ok(g < src.indexOf(call), `${file}: the check comes before ${call}`);
    };
    before('class-lists.js', 'if (!rights.own && !rights.staff) {\n    root.replaceChildren(nothingHere());', "api('/class-lists/filters')");
    before('thesis.js', "else if (!state.me.own && !state.me.supervising && !state.me.office) $('#th-root').replaceChildren(nothingHere());", '  else draw();');
    before('credit-transfer.js', "if (!state.me.office && !state.me.own) {\n    $('#tr-root').replaceChildren(nothingHere());", 'draw(caseId);');
    assert.match(read(root, 'public', 'js', 'pages', 'class-timetable-exams.js'), /export function examsOn\(me\) \{\n {2}return featureOn\('examTimetable'\) && Boolean\(me && me\.exams && me\.exams\.own\);/, 'only a person with exams of their own asks for them (no 403 for staff)');
  });

  await check('s13b audit: scores typed in the assignment grid and not saved are not lost without a question: leaving or reloading the page warns, and the filter or page buttons ask first', () => {
    const src = read(root, 'public', 'js', 'pages', 'assignments-scoring.js');
    assert.match(src, /window\.addEventListener\('beforeunload', \(event\) => \{\n {4}if \(!unsavedScores\(\)\) return;\n {4}event\.preventDefault\(\);/);
    assert.match(src, /for \(const grid of typed\) if \(!grid\.box\.isConnected \|\| !grid\.edits\.size\) typed\.delete\(grid\);/);
    assert.match(src, /if \(edits\.size && !\(await confirmBox\(t\('assignments\.leaveUnsaved'\)/);
    assert.match(src, /if \(!\(await leave\(\{ status: filter\.value, offset: 0 \}\)\)\) filter\.value = status;/, 'a cancelled filter change keeps the list and its filter');
    assert.equal((src.match(/btn\(t\('assignments\.(prev|next)'\), \(\) => leave\(/g) || []).length, 2);
    for (const lang of ['en', 'th']) {
      const dict = JSON.parse(read(root, 'public', 'i18n', `${lang}.json`));
      for (const key of ['assignments.leaveUnsaved', 'assignments.leaveUnsavedTitle', 'assignments.leaveUnsavedGo']) assert.ok(dict[key], `${key} (${lang})`);
    }
  });

  await check('s13b audit: Escape in a category of the phone More sheet always goes back to the first level (handled on the key itself, so Chrome\'s limit on repeated cancel events cannot close the whole sheet on the third try)', () => {
    const src = read(root, 'public', 'js', 'core', 'nav.js');
    const sheet = src.slice(src.indexOf('function openSheet('), src.indexOf('function showCurrent('));
    assert.match(sheet, /dialog\.addEventListener\('keydown', \(e\) => \{\n {4}if \(e\.key !== 'Escape' \|\| !menu\.level\(\)\) return;\n {4}e\.preventDefault\(\);\n {4}menu\.show\(null, true\);/);
    assert.match(sheet, /dialog\.addEventListener\('cancel', \(e\) => \{\n {4}if \(!menu\.level\(\)\) return;/, 'the cancel event (a phone\'s back gesture) still goes back first');
  });

  await check('s13b audit: the account page of a teacher, staff member or admin shows "Account number" from its first word list (no raw key announcements.col.number while the whole dictionary loads)', () => {
    const { createPageText } = require(path.join(root, 'server', 'lib', 'page-text.js'));
    const dict = (lang) => JSON.parse(read(root, 'public', 'i18n', `${lang}.json`));
    const text = createPageText({ publicDir: path.join(root, 'public'), viewsDir: path.join(root, 'views'), dictionaries: dict });
    for (const lang of ['en', 'th']) {
      const entry = text.forView('profile', lang);
      assert.ok(entry.keys.includes('announcements.col.number'), `profile ${lang}`);
      assert.ok(entry.keys.includes('profile.studentId'), `profile ${lang} keeps the student label`);
    }
    const rp = require(path.join(root, 'server', 'lib', 'role-pages.js'));
    const html = read(root, 'views', 'profile.html');
    assert.match(rp.withIdLabel(html, false), /<dt data-i18n="announcements\.col\.number"><\/dt>/);
    assert.match(rp.withIdLabel(html, true), /<dt data-i18n="profile\.studentId"/);
  });

  await check('s13b audit: grade office staff who hold the grade rights for some units only (a dean) see "type a section or a student" on the change history tab, not "some fields are not valid, try again" from a list they may not ask for', async () => {
    const lib = read(root, 'server', 'lib', 'grades', 'index.js');
    assert.match(lib, /allUnits: svc\.rights\.scopeOf\(user, \['grades\.manage', 'grades\.review'\]\) === null/);
    assert.match(read(root, 'public', 'js', 'pages', 'grade-office.js'), /setUpAudit\(\$\('#go-view-audit'\), \{ allUnits: Boolean\(me && me\.grades && me\.grades\.allUnits\) \}\)/);
    const box = sandbox(root, { 'public/js/pages/grade-office-changes.js': 'pages/grade-office-changes.js', 'public/js/pages/grade-audit-words.js': 'pages/grade-audit-words.js', 'public/js/components/table-cards.js': 'components/table-cards.js' }, {
      'core/api.js': 'export const calls = []; export async function api(url) { calls.push(url); return { items: [], total: 0 }; }',
      'core/dom.js': 'export const h = (tag, attrs = {}, ...kids) => ({ tag, attrs, kids: kids.flat(), value: "", addEventListener() {}, replaceChildren(...k) { this.kids = k; } });',
      'core/i18n.js': 'export const t = (k) => k; export const pick = (x) => x;',
      'core/format.js': 'export const formatDate = (x) => x; export const formatDateTime = (x) => x;',
      'core/toast.js': 'export const toast = () => {};',
      'components/states.js': 'export const skeletons = () => []; export const emptyState = (m) => ({ empty: m }); export const errorState = () => ({ error: true });',
      'pages/grade-staff-common.js': 'export const gradeError = (e) => e; export const studentLabel = (x) => x; export const sectionTitle = (x) => x; export const queryOf = () => ""; export const moreButton = () => ({}); export const field = (id, label, input) => input; export const openCaseDialog = () => {}; export const openSheetDialog = () => {};',
    });
    try {
      const { setUpAudit } = await import(box.url('pages/grade-office-changes.js'));
      const { calls } = await import(box.url('core/api.js'));
      const root1 = { replaceChildren(...k) { this.kids = k; } };
      const scoped = setUpAudit(root1, { allUnits: false });
      await scoped.load();
      assert.equal(calls.length, 0, 'no request for a list the person may not ask for');
      const out = root1.kids[1];
      assert.equal(JSON.stringify(out.kids).includes('gradestaff.audit.pickFirst'), true);
      const root2 = { replaceChildren(...k) { this.kids = k; } };
      await setUpAudit(root2, { allUnits: true }).load();
      assert.equal(calls.length, 1, 'staff over every unit still get the whole history at once');
    } finally {
      box.done();
    }
    for (const lang of ['en', 'th']) assert.ok(JSON.parse(read(root, 'public', 'i18n', `${lang}.json`))['gradestaff.audit.pickFirst'], lang);
  });

  await check('s13b audit: office staff whose rights cover some units only no longer see a Settings tab that the server refuses (registration, exams, leave and make-up exams, academic standing): the session says whether they may change the settings', () => {
    const lib = (name) => read(root, 'server', 'lib', name, 'index.js');
    assert.match(lib('registration'), /svc\.session = async \(user\) => \(\{ own: svc\.rights\.isStudent\(user\), office: svc\.rights\.office\(user\), settings: svc\.rights\.root\(user\) \}\);/);
    assert.match(lib('standing'), /settings: svc\.can\(user, \{ unitId: rootId\(\) \}\) \}\);/);
    assert.match(lib('exams'), /settings: access\.can\(user, 'exams\.manage', \{ unitId: access\.tree\(\)\.rootId \}\)/);
    assert.match(lib('absences'), /settings: access\.can\(user, 'absences\.manage', \{ unitId: access\.tree\(\)\.rootId \}\)/);
    const api = (name) => read(root, 'server', 'api', `${name}.js`);
    assert.match(api('exams'), /const rootManager = \(user\) => access\.can\(user, 'exams\.manage', \{ unitId: access\.tree\(\)\.rootId \}\)/, 'the session flag follows the same rule as the settings endpoint');
    assert.match(api('absences'), /const rootManager = \(user\) => access\.can\(user, 'absences\.manage', \{ unitId: access\.tree\(\)\.rootId \}\)/);
    const page = (name) => read(root, 'public', 'js', 'pages', `${name}.js`);
    assert.match(page('registration-office'), /me && me\.registration && me\.registration\.settings \? 'settings' : ''/);
    assert.match(page('exam-office'), /me && me\.exams && me\.exams\.settings \? 'settings' : ''/);
    assert.match(page('absences'), /a\.settings \? 'settings' : ''/);
    assert.match(page('standing'), /if \(office && me\.standing\.settings\) tabs\.push\('settings'\);/);
  });

  await check('s13b audit: a page whose branding could not load keeps the institution name the server wrote (the privacy notice logo link never loses its name), and a clamped text shows "Read more" when wider letter or word spacing is applied by a style sheet', async () => {
    const box = sandbox(root, { 'public/js/core/brand.js': 'core/brand.js' }, {
      'core/api.js': 'export const api = async () => ({});',
      'core/dom.js': 'export const h = () => ({});',
      'core/i18n.js': 'export const getLang = () => "th";',
    });
    try {
      const { applyBranding } = await import(box.url('core/brand.js'));
      const slot = { textContent: 'มหาวิทยาลัยตัวอย่าง' };
      const page = { querySelectorAll: (sel) => (sel === '[data-brand="institution"]' ? [slot] : []) };
      applyBranding({ appName: 'Scholaryx', institution: {} }, page);
      assert.equal(slot.textContent, 'มหาวิทยาลัยตัวอย่าง', 'an empty fallback does not blank the name');
      applyBranding({ appName: 'Scholaryx', institution: { nameLocal: 'มหาวิทยาลัยใหม่' } }, page);
      assert.equal(slot.textContent, 'มหาวิทยาลัยใหม่');
    } finally {
      box.done();
    }
    const reveal = read(root, 'public', 'js', 'components', 'reveal.js');
    assert.match(reveal, /new MutationObserver\(soon\)\.observe\(document\.head, \{ childList: true, subtree: true, attributes: true, attributeFilter: \['media', 'disabled', 'href'\] \}\);/);
    assert.match(reveal, /clamps\.set\(box, measure\);\n {2}watchStyles\(\);/);
  });

  await withServer(root, async ({ call }) => {
    await check('s13b audit: the university pages\' menu and footer leave out a link to an /edu/ page that does not exist (the sample "Demonstration School"), and keep the pages that do', async () => {
      for (const page of ['/sitemap', '/edu/', '/news']) {
        const r = await call('GET', page);
        assert.equal(r.status, 200, page);
        assert.doesNotMatch(r.text, /href="\/edu\/demo-school\/"/, `${page} links a page that is not there`);
        assert.match(r.text, /href="\/programs"/, `${page} keeps the faculties link`);
      }
      assert.equal((await call('GET', '/edu/demo-school/')).status, 404);
    });
  });
}

module.exports = { s13bAuditChecks };
