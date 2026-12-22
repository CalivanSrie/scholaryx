'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { startAdmissionsServer, ADMIN } = require('./admissions-fixture');
const { SAMPLE_SEED } = require('../lib/fixtures');

const DAY = 24 * 3600e3;
const iso = (ms) => new Date(ms).toISOString();
const APP = { 'X-Scholaryx-App': '1' };
const HOSTILE = 'Page "x" onmouseover=\'alert(1)\' & co';

function signedInPages(root) {
  const source = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  const block = /const PAGES = \{([\s\S]*?)\n\};/.exec(source);
  assert.ok(block, 'PAGES not found in server/index.js');
  const paths = [...block[1].matchAll(/^\s*'(\/[a-z-]*)': \{[^\n]*auth: true/gm)].map((m) => m[1]);
  assert.ok(paths.includes('/console') && paths.includes('/home') && paths.includes('/staff'), 'the signed-in pages were read');
  return [...new Set([...paths, '/admin'])];
}

async function seedFiles(tmp, root, { notice, round }) {
  fs.mkdirSync(path.join(tmp, 'admissions'), { recursive: true });
  const dbFile = path.join(tmp, 'db.json');
  const createJson = require('../../server/db/adapters/json');
  const db = await createJson({ file: dbFile, seed: SAMPLE_SEED }, { root });
  if (notice) {
    const now = new Date().toISOString();
    const made = await db.savePrivacyNotice({
      id: `pn_${crypto.randomUUID()}`, audience: 'everyone', status: 'draft', title: { en: 'Privacy', th: 'ความเป็นส่วนตัว' },
      blocks: [{ kind: 'paragraph', text: { en: 'x', th: 'x' } }], number: null, publishedAt: null, publishedBy: null, createdBy: 'u', createdAt: now, updatedAt: now,
    }, { expectedVersion: 0 });
    await db.publishPrivacyNotice({ id: made.id, expectedVersion: made.version, by: 'u', at: now });
  }
  if (typeof db.close === 'function') await db.close();
  const admissionsFile = path.join(tmp, 'admissions', 'admissions.json');
  const { ConflictError } = require('../../server/db');
  const adb = await require('../../server/db/admissions/admissions-json')({ file: admissionsFile }, { ConflictError });
  const code = `S${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  await adb.saveRound({ code, name: { en: `Round ${code}`, th: `รอบ ${code}` }, kind: 'portfolio', status: round, opensAt: iso(Date.now() - DAY), closesAt: iso(Date.now() + 30 * DAY), createdBy: 'staff-x' });
  await adb.close();
  return { dbFile, admissionsFile };
}

async function startSite(root, state) {
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'scx-sitemap-'));
  const files = await seedFiles(tmp, root, state);
  const s = await startAdmissionsServer(root, {
    features: { admissions: true, privacy: true, verify: true, website: true, facultySites: true, messages: true, landing: true },
    env: { SCX_JSON_FILE: files.dbFile, SCX_ADMISSIONS_JSON_FILE: files.admissionsFile },
  });
  const stop = async () => {
    await s.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  return { ...s, stop };
}

const hrefs = (html) => new Set([...html.matchAll(/href="(\/[^"#?]*)/g)].map((m) => m[1]));
const listed = (html) => {
  const start = html.indexOf('<div class="sm-groups">');
  assert.ok(start >= 0, 'the list of pages is there');
  return hrefs(html.slice(start, html.indexOf('</main>', start)));
};
const allowed = (robots) => new Set([...robots.matchAll(/^Allow: (\S+)$/gm)].map((m) => m[1]));
const locPaths = (xml) => new Set([...xml.matchAll(/<loc>https?:\/\/[^/<]+(\/[^<?]*)/g)].map((m) => m[1]));

function noSignedInPages(where, found, banned) {
  const hits = banned.filter((p) => found.has(p) || [...found].some((f) => f.startsWith(`${p}/`)));
  assert.deepEqual(hits, [], `${where} names no page behind sign-in`);
}

async function sitemap1218Checks({ check, root }) {
  const banned = signedInPages(root);

  await check('sitemap 12-18: the page renderer escapes every name it is given', async () => {
    const { renderSitemap } = require(path.join(root, 'server', 'lib', 'sitemap-page.js'));
    const { publicView } = require(path.join(root, 'server', 'lib', 'landing.js'));
    const { createDictionaries } = require(path.join(root, 'server', 'lib', 'landing-page.js'));
    const { normalizeSettings } = require(path.join(root, 'server', 'lib', 'site-pages.js'));
    const dict = createDictionaries(path.join(root, 'public'))('th');
    const html = renderSitemap({
      view: publicView({}), branding: { appName: 'Scholaryx', institution: { name: 'U & "Co"', nameLocal: '<b>มหาวิทยาลัย</b>' } },
      lang: 'th', dict, origin: 'https://uni.example', defaultLang: 'th', langs: ['th', 'en'], year: 2026, query: new URLSearchParams(), sitemap: true,
      site: normalizeSettings({ enabled: true }),
      links: { main: ['/', '/news'], contact: ['/contact'], services: ['/verify'] },
      sites: [{ kind: 'faculty', code: 'evil', published: true, faculty: { th: '<script>alert(1)</script>', en: 'Evil' }, intro: '', blocks: [], pages: [{ id: '1', published: true, title: { th: '"><img src=x onerror=alert(1)>', en: 'x' }, blocks: [] }] }],
    });
    assert.doesNotMatch(html, /<script>alert|<img src=x|<b>มหาวิทยาลัย/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(html, /<h1 class="st-article__title">แผนผังเว็บไซต์<\/h1>/);
    assert.match(html, /href="\/edu\/evil\/1"/);
  });

  let a = null;
  try {
    a = await startSite(root, { notice: false, round: 'draft' });
    const { call, signIn } = a;
    const admin = (method, url, body) => call(method, url, { as: 'admin', body });
    const setFeatures = async (changes) => {
      await signIn('admin', ADMIN);
      const r = await admin('POST', '/api/admin/features', { changes, password: ADMIN.password });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    };
    await signIn('admin', ADMIN);
    const added = await admin('POST', '/api/site/faculties', { code: 'sitemapx', faculty: { th: 'คณะทดสอบแผนผัง', en: 'Sitemap Test Faculty' } });
    assert.equal(added.status, 200, JSON.stringify(added.data));
    const saved = await admin('POST', '/api/site/faculties/sitemapx', {
      published: true,
      pages: [{ title: { th: HOSTILE, en: HOSTILE }, blocks: [] }, { title: { th: 'ร่างลับ', en: 'Secret draft' }, published: false, blocks: [] }],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));

    await check('sitemap 12-18: /sitemap lists the public pages that are on, in Thai and English, with the shared header and footer', async () => {
      const th = await call('GET', '/sitemap');
      assert.equal(th.status, 200);
      assert.match(th.data, /<html lang="th"/);
      assert.match(th.data, /<h1 class="st-article__title">แผนผังเว็บไซต์<\/h1>/);
      assert.match(th.data, /<header class="st-head">/, 'the university pages\' header');
      assert.match(th.data, /<footer class="st-foot">/);
      assert.match(th.data, /Powered by <strong>ArkadianHaus<\/strong>/);
      assert.match(th.data, /<meta name="robots" content="index, follow">/);
      assert.match(th.data, /<link rel="stylesheet" href="\/css\/pages\/sitemap\.css\?v=[A-Za-z0-9_-]{16}">/);
      const links = listed(th.data);
      for (const p of ['/', '/edu/', '/news', '/programs', '/units', '/contact', '/qa', '/feedback', '/verify', '/edu/sitemapx/', '/edu/sitemapx/1']) assert.ok(links.has(p), `links to ${p}`);
      for (const p of ['/privacy-notice', '/apply', '/login', '/edu/sitemapx/2']) assert.ok(!links.has(p), `${p} is not listed`);
      assert.doesNotMatch(th.data, /ร่างลับ|Secret draft/, 'an unpublished page is not named');
      noSignedInPages('/sitemap', links, banned);
      const en = await call('GET', '/sitemap?lang=en');
      assert.equal(en.status, 200);
      assert.match(en.data, /<html lang="en"/);
      assert.match(en.data, /<h1 class="st-article__title">Site map<\/h1>/);
      assert.match(en.data, /<h2 class="sm-group__title" id="sm-main">Main pages<\/h2>/);
      assert.match(en.data, /<a href="\/sitemap\?lang=th" hreflang="th"/);
    });

    await check('sitemap 12-18: a hostile page title is escaped on /sitemap', async () => {
      const html = (await call('GET', '/sitemap?lang=en')).data;
      assert.ok(html.includes('Page &quot;x&quot; onmouseover=&#39;alert(1)&#39; &amp; co'), 'the title is shown escaped');
      assert.ok(!html.includes(HOSTILE), 'never as it was typed');
      assert.doesNotMatch(html, /onmouseover='/);
    });

    await check('sitemap 12-18: no public footer links to /sitemap (owner decision 13B), the page still opens when typed; the app is sent away from it', async () => {
      for (const p of ['/', '/news', '/programs', '/units', '/contact', '/edu/', '/edu/sitemapx/', '/edu/sitemapx/1']) {
        const r = await call('GET', p);
        assert.equal(r.status, 200, p);
        assert.doesNotMatch(r.data, /href="\/sitemap["?]/, `${p} has no link to the site map`);
      }
      const page = await call('GET', '/sitemap');
      assert.equal(page.status, 200);
      assert.doesNotMatch(page.data, /class="sitemap-link"/);
      assert.equal((await call('GET', '/sitemap', { headers: APP })).status, 302);
    });

    await check('sitemap 12-18: sitemap.xml and robots.txt list /sitemap and /verify, not an unpublished notice or a closed admissions, and nothing behind sign-in', async () => {
      const robots = (await call('GET', '/robots.txt')).data;
      const xml = (await call('GET', '/sitemap.xml')).data;
      const allow = allowed(robots);
      const locs = locPaths(xml);
      for (const p of ['/sitemap', '/verify']) {
        assert.ok(allow.has(p), `robots.txt allows ${p}`);
        assert.ok(locs.has(p), `sitemap.xml lists ${p}`);
      }
      assert.match(xml, /\/sitemap\?lang=en<\/loc>/);
      for (const p of ['/privacy-notice', '/apply']) {
        assert.ok(!allow.has(p), `robots.txt does not name ${p}`);
        assert.ok(!locs.has(p), `sitemap.xml does not list ${p}`);
      }
      noSignedInPages('robots.txt Allow lines', allow, banned);
      noSignedInPages('sitemap.xml', locs, banned);
      assert.doesNotMatch(robots, /console|\/admin/, 'the back office is not named at all');
    });

    await check('sitemap 12-18: only the front page on: /sitemap stays, in the front page\'s frame, without the university pages', async () => {
      await setFeatures({ website: false });
      const r = await call('GET', '/sitemap');
      assert.equal(r.status, 200);
      assert.match(r.data, /<header class="lp-sub">/);
      assert.match(r.data, /<footer class="lp-foot">/);
      assert.doesNotMatch(r.data, /class="sitemap-link"/);
      const links = listed(r.data);
      for (const p of ['/', '/programs', '/verify']) assert.ok(links.has(p), `links to ${p}`);
      for (const p of ['/edu/', '/units', '/contact', '/edu/sitemapx/']) assert.ok(!links.has(p), `${p} is off`);
      assert.ok(allowed((await call('GET', '/robots.txt')).data).has('/sitemap'));
    });

    await check('sitemap 12-18: front page and university pages both off: /sitemap is not found and not listed', async () => {
      await setFeatures({ website: false, landing: false });
      const r = await call('GET', '/sitemap', { headers: { Accept: 'text/html' } });
      assert.equal(r.status, 404);
      assert.doesNotMatch(r.data, /href="\/sitemap"/, 'the error page does not lead to it');
      assert.ok(!allowed((await call('GET', '/robots.txt')).data).has('/sitemap'));
      assert.ok(!locPaths((await call('GET', '/sitemap.xml')).data).has('/sitemap'));
      await setFeatures({ website: true, landing: true });
      assert.equal((await call('GET', '/sitemap')).status, 200, 'back once a public page is on');
    });
  } finally {
    if (a) await a.stop();
  }

  let b = null;
  try {
    b = await startSite(root, { notice: true, round: 'open' });
    const { call } = b;
    await check('sitemap 12-18: a published privacy notice and an open admissions round are listed on /sitemap and robots.txt, and in sitemap.xml unless the page asks not to be indexed', async () => {
      assert.equal((await call('GET', '/api/privacy/notice')).status, 200, 'the notice is published');
      const links = listed((await call('GET', '/sitemap')).data);
      const allow = allowed((await call('GET', '/robots.txt')).data);
      const locs = locPaths((await call('GET', '/sitemap.xml')).data);
      for (const p of ['/privacy-notice', '/apply', '/verify', '/sitemap']) {
        assert.ok(allow.has(p), `robots.txt allows ${p}`);
        if (p === '/apply') assert.ok(!locs.has(p), 'sitemap.xml leaves out /apply, which asks search engines not to index it');
        else assert.ok(locs.has(p), `sitemap.xml lists ${p}`);
        if (p !== '/sitemap') assert.ok(links.has(p), `/sitemap links to ${p}`);
      }
      noSignedInPages('/sitemap', links, banned);
      noSignedInPages('sitemap.xml', locs, banned);
    });
  } finally {
    if (b) await b.stop();
  }
}

module.exports = { sitemap1218Checks };
