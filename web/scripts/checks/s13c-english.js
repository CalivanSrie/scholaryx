// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const THAI = /[\u0E00-\u0E7F]/;
const ENV_NAMES = ['SCX_PRIVATE_DIR', 'SCX_UPLOAD_DIR', 'SCX_SITE_DIR', 'SCX_FORMS_DIR', 'SCX_BACKUP_DIR'];

const clone = (v) => JSON.parse(JSON.stringify(v));
function fakeSettings(base = {}, overrides = {}) {
  let saved = clone(overrides);
  return {
    get: () => ({ ...clone(base), ...clone(saved) }),
    getOverrides: () => clone(saved),
    saveOverrides: (next) => { saved = clone(next); },
    audit() {},
  };
}
const withLangs = (def, more = {}) => fakeSettings({}, { languages: { enabled: ['en', 'th'], default: def }, ...more });
const query = (o = {}) => ({ get: (k) => (o[k] === undefined ? null : String(o[k])) });

async function withEnv(values, fn) {
  const saved = Object.fromEntries(ENV_NAMES.map((k) => [k, process.env[k]]));
  for (const k of ENV_NAMES) delete process.env[k];
  Object.assign(process.env, values);
  try {
    return await fn();
  } finally {
    for (const k of ENV_NAMES) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

async function unitChecks({ check, root }) {
  const repo = path.resolve(root, '..');
  const languages = require(path.join(root, 'server', 'lib', 'languages'));

  await check('english default: the shipped branding says English, and an installation that ran before without a language setting now starts in English', async () => {
    const branding = JSON.parse(fs.readFileSync(path.join(root, 'config', 'branding.json'), 'utf8'));
    assert.equal(branding.locale, 'en');
    const old = fakeSettings({}, { landing: { enabled: true } });
    assert.equal(languages.start(old, {}).default, 'en', 'no earlier default given');
    const unknown = fakeSettings({}, { landing: { enabled: true } });
    assert.equal(languages.start(unknown, { oldDefault: 'xx' }).default, 'en', 'an unknown earlier default');
    const keysOnly = fakeSettings();
    assert.equal(languages.start(keysOnly, { envState: { fileValues: { SCX_FILES_KEY: 'k' } }, oldDefault: branding.locale }).default, 'en');
    const chose = fakeSettings({}, { landing: { enabled: true } });
    assert.equal(languages.start(chose, { oldDefault: 'th' }).default, 'th', 'an operator who set Thai in their own branding keeps it');
    const saved = withLangs('th');
    assert.equal(languages.start(saved, { oldDefault: 'en' }), null, 'a saved choice is never rewritten');
    assert.equal(languages.defaultLang(saved), 'th');
  });

  await check('english default: the demo data set uses the real installation\'s languages, or English, never the Thai default it wrote for itself', async () => {
    const sm = require(path.join(root, 'server', 'lib', 'site-mode'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-english-demo-'));
    try {
      const set = (name) => {
        const base = path.join(tmp, name);
        const privateDir = path.join(base, 'private');
        fs.mkdirSync(path.join(privateDir, 'demo'), { recursive: true });
        return {
          privateDir,
          env: { SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(base, 'uploads'), SCX_SITE_DIR: path.join(base, 'site'), SCX_FORMS_DIR: path.join(base, 'files'), SCX_BACKUP_DIR: path.join(base, 'backups') },
          envState: { dir: privateDir, file: path.join(privateDir, 'secrets.env'), external: new Set(), fileValues: {} },
        };
      };
      const legacy = { site: { publicUrl: '' }, languages: { enabled: ['en', 'th'], default: 'th' } };
      const none = set('none');
      fs.writeFileSync(path.join(none.privateDir, 'settings.json'), JSON.stringify({ landing: { enabled: true } }));
      fs.writeFileSync(path.join(none.privateDir, 'demo', 'settings.json'), JSON.stringify(legacy));
      await withEnv(none.env, () => {
        const demo = sm.settingsFor('demo', { appConfig: { server: {}, site: {} }, envState: none.envState });
        assert.deepEqual(demo.get().languages, { enabled: ['en', 'th'], default: 'en' });
        assert.equal(languages.defaultLang(demo), 'en');
        assert.equal(languages.start(demo, { oldDefault: 'th' }), null, 'the demo writes no language setting of its own');
      });
      const thai = set('thai');
      fs.writeFileSync(path.join(thai.privateDir, 'settings.json'), JSON.stringify({ languages: { enabled: ['en', 'th'], default: 'th' } }));
      fs.writeFileSync(path.join(thai.privateDir, 'demo', 'settings.json'), JSON.stringify({ ...legacy, languages: { enabled: ['en', 'th'], default: 'en' } }));
      await withEnv(thai.env, () => {
        const demo = sm.settingsFor('demo', { appConfig: { server: {}, site: {} }, envState: thai.envState });
        assert.equal(languages.defaultLang(demo), 'th', 'the real installation chose Thai, so the demo keeps Thai');
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('english default: a class list exported without ?lang= comes in the default language, and ?lang= still picks', async () => {
    const { createClassLists } = require(path.join(root, 'server', 'lib', 'class-lists'));
    const { readXlsx } = require(path.join(root, 'server', 'lib', 'imports', 'xlsx'));
    const db = {
      listClassList: async () => ({ total: 1, items: [{ userId: 'u1', studentId: '64000001', name: { en: 'Somchai J.', th: 'สมชาย ใจดี' }, status: '', cohortGroup: '' }] }),
      addClassListView: async () => {}, addRecordViews: async () => {}, getStudentRecord: async () => null,
    };
    const access = { isHeld: () => false, can: () => true, scopeUnits: () => null, tree: () => ({ byId: new Map(), list: [], descendants: () => new Set() }), is: { student: () => false } };
    const head = async (settings, q) => {
      const out = await createClassLists({ db, settings, access, log: { warn() {} } }).exportXlsx({ id: 'staff-1', active: true }, query(q));
      return readXlsx(out.buffer);
    };
    const first = (rows) => rows[0].cells[0];
    assert.equal(first(await head(withLangs('en'), {})), 'No.');
    assert.equal(first(await head(withLangs('en'), { lang: 'th' })), 'ลำดับ');
    assert.equal(first(await head(withLangs('th'), {})), 'ลำดับ', 'an installation with Thai as its default keeps Thai');
    assert.equal(first(await head(withLangs('th'), { lang: 'en' })), 'No.');
    assert.equal(languages.askedOr('', withLangs('en')), 'en');
    assert.equal(languages.askedOr('xx', withLangs('th')), 'th');
    assert.equal(languages.askedOr('th', withLangs('en')), 'th');
  });

  await check('english default: receipts use the default language until the fees office picks one', async () => {
    const { createFees } = require(path.join(root, 'server', 'lib', 'fees'));
    const receiptLang = (settings) => createFees({ db: {}, settings, access: {} }).config().receiptLang;
    assert.equal(receiptLang(withLangs('en')), 'en');
    assert.equal(receiptLang(withLangs('th')), 'th');
    assert.equal(receiptLang(withLangs('en', { fees: { currency: 'THB' } })), 'en', 'settings saved without a receipt language');
    assert.equal(receiptLang(withLangs('en', { fees: { receiptLang: 'th' } })), 'th', 'a language the office picked is kept');
  });

  await check('english default: the ready-made 502/503/504 pages and the app\'s own pages open in English with Thai below', async () => {
    const pages = [
      ...[502, 503, 504].map((c) => path.join(root, 'public', 'errors', `${c}.html`)),
      ...['index.html', path.join('login', 'index.html'), 'offline.html'].map((f) => path.join(repo, 'app', 'www', f)),
    ].filter((f) => !f.includes(`${path.sep}app${path.sep}`) || fs.existsSync(path.join(repo, 'app')));
    for (const file of pages) {
      const html = fs.readFileSync(file, 'utf8');
      const name = path.relative(repo, file);
      assert.match(html, /<html lang="en">/, name);
      const body = html.slice(html.indexOf('<main'));
      const firstText = /<(h1|p)>([^<]+)</.exec(body.replace(/<h1>Scholaryx<\/h1>/, ''));
      assert.ok(firstText && !THAI.test(firstText[2]), `${name}: English comes first`);
      assert.match(body, /<(p|div)[^>]* lang="th">[^<]*[\u0E00-\u0E7F]/, `${name}: Thai is still there`);
      for (const m of body.matchAll(/>([^<>]*[\u0E00-\u0E7F][^<>]*)</g)) {
        const before = body.slice(0, m.index + 1);
        assert.match(before, /lang="th"[^>]*>$/, `${name}: Thai text is marked lang="th": ${m[1].trim()}`);
      }
    }
  });

  await check('english default: the READMEs are English only, and the README pictures and app fallbacks default to English', async () => {
    for (const file of ['README.md', path.join('web', 'README.md'), path.join('app', 'README.md')]) {
      const full = path.join(repo, file);
      if (!fs.existsSync(full)) continue;
      const lines = fs.readFileSync(full, 'utf8').split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => THAI.test(l));
      assert.deepEqual(lines, [], `${file} has Thai text`);
    }
    const shots = fs.readFileSync(path.join(root, 'scripts', 'readme-screenshots.js'), 'utf8');
    assert.match(shots, /argOf\(args, 'lang'\) \|\| 'en'/);
    assert.match(shots, /\(default en\)/);
    const notes = fs.readFileSync(path.join(root, 'public', 'js', 'components', 'notifications.js'), 'utf8');
    assert.doesNotMatch(notes, /documentElement\.lang \|\| 'th'/);
  });

  await check('english default: the English README pictures use an English name for the sample student, and the shared sample data keeps its Thai name', async () => {
    const before = fs.readFileSync(SAMPLE_SEED, 'utf8');
    const { seedFor } = require(path.join(root, 'scripts', 'readme-screenshots.js'));
    const studentOf = (seed) => seed.users.find((u) => u.studentId === '64000001');
    const en = studentOf(seedFor('en'));
    assert.ok(en && en.name && !THAI.test(en.name), `the English pictures show the sample student as ${en && en.name}`);
    const th = studentOf(seedFor('th'));
    assert.ok(th && THAI.test(th.name), 'the Thai pictures keep the Thai name');
    assert.equal(fs.readFileSync(SAMPLE_SEED, 'utf8'), before, 'the shared sample data is not changed');
  });
}

async function serverChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-english-'));
  const dbFile = path.join(tmp, 'db.json');
  const privateDir = path.join(tmp, 'private');
  await require('../../server/db/adapters/json')({ file: dbFile, seed: SAMPLE_SEED }, { root });
  fs.mkdirSync(privateDir, { recursive: true });
  useSampleConfig(privateDir);
  const appFile = path.join(privateDir, 'config', 'app.json');
  const app = JSON.parse(fs.readFileSync(appFile, 'utf8'));
  delete app.languages;
  fs.writeFileSync(appFile, JSON.stringify(app));
  fs.writeFileSync(path.join(privateDir, 'settings.json'), JSON.stringify({ landing: { enabled: true } }));

  const port = await testPort(process.env.SCX_ENGLISH_PORT, 'SCX_ENGLISH_PORT');
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1',
      SCX_JSON_FILE: dbFile, SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
      SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_BACKUP_DIR: path.join(tmp, 'backups'),
      SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_JOBS: '0', SCX_SITE_MODE_LOCK: 'real',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const closed = new Promise((resolve) => server.once('close', resolve));

  let session = '';
  const get = async (url, cookie = '') => {
    const res = await fetch(base + url, { redirect: 'manual', headers: { Accept: 'text/html', ...(cookie ? { Cookie: cookie } : {}) } });
    return { status: res.status, headers: res.headers, html: await res.text() };
  };
  const htmlLang = (html) => (/<html lang="([a-z]{2})"/.exec(html) || [])[1];
  const PAGES = ['/login', '/forgot', '/verify', '/', '/news', '/edu/', '/no-such-page'];

  try {
    await waitForServer(server, port, () => log);

    await check('english default (server): an installation that ran before without a language setting opens in English for a first visit', async () => {
      assert.match(log, /\[languages\] kept the earlier default language: en/);
      const saved = JSON.parse(fs.readFileSync(path.join(privateDir, 'settings.json'), 'utf8'));
      assert.deepEqual(saved.languages, { enabled: ['en', 'th'], default: 'en' });
      assert.deepEqual(saved.landing, { enabled: true }, 'other settings stay');
      const b = await (await fetch(`${base}/api/branding`)).json();
      assert.equal(b.languages.default, 'en');
      assert.deepEqual(b.languages.enabled, ['en', 'th'], 'Thai stays on');
      let seen = 0;
      for (const url of PAGES) {
        const r = await get(url);
        if (r.status !== 200 && url !== '/no-such-page') continue;
        seen += 1;
        assert.equal(htmlLang(r.html), 'en', `${url} (${r.status})`);
        if (r.status === 200) assert.equal(r.headers.get('content-language'), 'en', url);
      }
      assert.ok(seen >= 5, `app, sign-in, public and error pages were opened (${seen})`);
      assert.equal((await get('/no-such-page')).status, 404);
    });

    await check('english default (server): the language switch still offers Thai, and a saved Thai choice still gives Thai', async () => {
      const login = await get('/login');
      assert.match(login.html, /data-langs="en th"/);
      const front = await get('/');
      if (front.status === 200) assert.match(front.html, /hreflang="th"/, 'the front page links to its Thai version');
      const error = await get('/no-such-page');
      assert.match(error.html, /hreflang="th"/, 'the error page offers Thai');
      for (const url of PAGES) {
        const r = await get(url, 'scx_lang=th');
        if (r.status !== 200 && url !== '/no-such-page') continue;
        assert.equal(htmlLang(r.html), 'th', `${url} with the Thai cookie`);
      }
      assert.equal(htmlLang((await get('/login?lang=th')).html), 'th');
      if (front.status === 200) {
        const picked = await get('/?lang=th');
        assert.equal(htmlLang(picked.html), 'th');
        assert.ok(picked.headers.getSetCookie().some((c) => c.startsWith('scx_lang=th')), 'picking Thai on a public page is remembered');
      }
      const sitemap = await (await fetch(`${base}/sitemap.xml`)).text();
      if (sitemap.includes('hreflang=')) {
        assert.match(sitemap, /hreflang="en" href="[^"?]*"/, 'the default language has the plain address');
        assert.match(sitemap, /hreflang="th" href="[^"]*\?lang=th"/, 'Thai is listed with ?lang=th');
        assert.doesNotMatch(sitemap, /\?lang=en/);
      }
    });

    await check('english default (server): a person who keeps Thai in their profile gets Thai without any cookie', async () => {
      const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: '64000001', password: 'scholaryx-demo' }) });
      assert.equal(res.status, 200);
      session = res.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('scx_sid=')) || '';
      assert.ok(session, 'signed in');
      const before = await get('/profile', session);
      assert.equal(htmlLang(before.html), 'en', 'no choice yet: English');
      const set = await fetch(`${base}/api/me/language`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: session }, body: JSON.stringify({ lang: 'th' }) });
      assert.equal(set.status, 200);
      assert.equal(htmlLang((await get('/profile', session)).html), 'th');
      const set2 = await fetch(`${base}/api/me/language`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: session }, body: JSON.stringify({ lang: 'en' }) });
      assert.equal(set2.status, 200);
    });
  } finally {
    server.kill();
    await closed;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function s13cEnglishChecks({ check, root }) {
  await unitChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { s13cEnglishChecks };
