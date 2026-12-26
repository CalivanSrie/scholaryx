'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');

const read = (root, ...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

function attrsOf(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z0-9-]+)(?:="([^"]*)")?/g)) out[m[1]] = m[2] === undefined ? '' : m[2];
  return out;
}

function fakeElement(attrs) {
  const dataset = {};
  for (const [k, v] of Object.entries(attrs)) if (k.startsWith('data-')) dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
  return {
    id: attrs.id || '',
    classList: new Set(String(attrs.class || '').split(/\s+/).filter(Boolean)),
    dataset,
    hidden: Object.hasOwn(attrs, 'hidden'),
    attrs: { ...attrs },
    listeners: {},
    textContent: '',
    setAttribute(n, v) { this.attrs[n] = String(v); },
    getAttribute(n) { return Object.hasOwn(this.attrs, n) ? this.attrs[n] : null; },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
  };
}

function integrationsPage(html) {
  const bar = /<div[^>]*\bid="ig-tabs"[^>]*>([\s\S]*?)<\/div>/.exec(html);
  const barAttrs = bar ? attrsOf(/<div([^>]*)>/.exec(bar[0])[1]) : {};
  const tabs = bar ? [...bar[1].matchAll(/<button([^>]*)>/g)].map((m) => fakeElement(attrsOf(m[1]))) : [];
  const views = [...html.matchAll(/<section([^>]*)>/g)].map((m) => fakeElement(attrsOf(m[1]))).filter((el) => el.classList.has('ig-view'));
  const message = fakeElement({ id: 'ig-message', hidden: '' });
  const byId = new Map([...views, message].map((el) => [el.id, el]));
  return { barAttrs, tabs, views, message, byId };
}

async function withServer(handler, fn) {
  const server = http.createServer((req, res) => {
    handler(req, res).catch((err) => {
      res.writeHead(500);
      res.end(String(err && err.message));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await fn(server.address().port);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

function get(port, file, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: `/${file}`, method, headers }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function hardeningDocsChecks({ check, root }) {
  await check('docs 71: the README names the systems and screens the code has: the six groups of Admin → Systems, every system in the web/README table, the scope link, and the menu path to the back office', async () => {
    const top = path.join(root, '..');
    const readme = fs.readFileSync(path.join(top, 'README.md'), 'utf8');
    const contributing = fs.readFileSync(path.join(top, 'CONTRIBUTING.md'), 'utf8');
    const webReadme = read(root, 'README.md');
    const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
    const { FEATURES, GROUPS } = require(path.join(root, 'server', 'lib', 'features.js'));
    assert.equal(en['features.title'], 'Systems');
    assert.match(readme, /\*\*Admin → Systems\*\*/);
    const heading = (name) => readme.match(new RegExp(`^## (?:[^\\w\\s]+ )?${name}.*$`, 'm'));
    const whatHeading = heading('What it does');
    const startHeading = heading('Quick start');
    assert.ok(whatHeading && startHeading && whatHeading.index < startHeading.index, 'the scope link target exists, before Quick start');
    const what = readme.slice(whatHeading.index, startHeading.index);
    const listed = [...what.matchAll(/^- \*\*([^*]+):\*\*/gm)].map((m) => m[1]);
    assert.deepEqual(listed, GROUPS.map((g) => en[`features.group.${g}`]), 'one list item per group, in the order and with the names of Admin → Systems');
    const table = [...webReadme.matchAll(/^\| [^|]+ \| `(\w+)` \|/gm)].map((m) => m[1]);
    assert.deepEqual([...table].sort(), FEATURES.map((f) => f.key).sort(), 'web/README lists every system once');
    const anchor = whatHeading[0].slice(3).toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
    assert.ok(contributing.includes(`[README](README.md#${anchor})`), `CONTRIBUTING points at the list of systems (#${anchor})`);
    assert.equal(en['nav.profile'], 'My account');
    const profileKeys = new Set([
      ...[...read(root, 'views', 'profile.html').matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]),
      ...['pages/profile.js', 'components/two-factor-panel.js'].flatMap((f) => [...read(root, 'public', 'js', f).matchAll(/\bt\('([a-zA-Z0-9_.]+)'/g)].map((m) => m[1])),
    ]);
    const shown = new Set([...profileKeys].map((k) => en[k]).filter(Boolean));
    const both = `${readme}\n${webReadme}`;
    const paths = [...both.matchAll(/\*\*My account → ([^*]+)\*\*/g)].map((m) => m[1]);
    assert.ok(paths.includes(en['profile.admin']), 'the READMEs send admins to the Administration row of My account');
    for (const p of paths) assert.ok(shown.has(p), `"My account → ${p}" names something the My account page shows`);
    const adminHtml = read(root, 'views', 'admin.html');
    const bar = adminHtml.slice(adminHtml.indexOf('id="admin-tabs"'), adminHtml.indexOf('</nav>', adminHtml.indexOf('id="admin-tabs"')));
    const tabNames = new Set([...bar.matchAll(/data-i18n="([^"]+)"/g)].map((m) => en[m[1]]));
    const adminPaths = [...both.matchAll(/Admin(?: back office)? → ([^*→\n(),.]+?)(?: →|\*\*|\)|,|\.)/g)].map((m) => m[1].trim());
    assert.ok(adminPaths.length >= 5, 'the guides name back-office tabs');
    for (const name of adminPaths) assert.ok(tabNames.has(name), `"Admin → ${name}" is a tab of the back office`);
    const presses = [...both.matchAll(/My account → [^*]+\*\*, press \*\*([^*]+)\*\*/g)].map((m) => m[1]);
    for (const b of presses) assert.ok(shown.has(b), `the button "${b}" is on the My account page`);
  });

  await check('docs 52: the connections page uses the shared staff tab bar (one tab per section, the existing section names) instead of jump links on one long page', async () => {
    const html = read(root, 'views', 'integrations.html');
    const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
    const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));
    const page = integrationsPage(html);
    assert.equal(page.barAttrs.role, 'tablist', 'the bar is a tablist');
    assert.ok(String(page.barAttrs.class || '').split(/\s+/).includes('staff-tabs'), 'the bar is the shared .staff-tabs component');
    assert.ok(page.barAttrs['data-i18n-label'], 'the tab bar has a name');
    assert.deepEqual(page.tabs.map((t) => t.dataset.view), ['keys', 'webhooks', 'docs', 'settings']);
    for (const tab of page.tabs) {
      assert.equal(tab.attrs.role, 'tab');
      assert.equal(tab.attrs.type, 'button');
      assert.equal(tab.attrs['aria-selected'], 'false', 'no tab is chosen before the script picks one');
      const key = tab.dataset.i18n;
      assert.ok(en[key] && th[key], `the tab label ${key} is an existing text in both languages`);
      const view = page.byId.get(`ig-view-${tab.dataset.view}`);
      assert.ok(view, `the tab ${tab.dataset.view} has its panel ig-view-${tab.dataset.view}`);
      assert.ok(view.hidden, `the panel ${view.id} is hidden until its tab is chosen`);
    }
    assert.ok(!/class="ig-tabs"/.test(html), 'the old row of jump links is gone');
    assert.ok(!/<a [^>]*href="#(keys|webhooks|docs|settings)"/.test(html), 'no jump links to sections on the same page');
    assert.ok(/href="\/css\/components\/tabs\.css"/.test(html), 'the page loads the shared tab styles');
    assert.ok(!/\.ig-tabs\b/.test(read(root, 'public', 'css', 'pages', 'integrations.css')), 'no page-only copy of a tab bar');
    const js = read(root, 'public', 'js', 'pages', 'integrations.js');
    assert.match(js, /import \{ setUpTabs \} from '\.\/office-tabs\.js'/, 'the page uses the shared tab code');
    assert.match(js, /setUpTabs\('ig', 'integrations'/);
    assert.match(js, /addEventListener\('hashchange', show\)/, 'an address with #section opens that tab, also while on the page');
    for (const file of ['integrations.js', 'integrations-keys.js', 'integrations-webhooks.js']) {
      assert.ok(!/\$\('#(keys|webhooks|settings)'\)\.hidden = false/.test(read(root, 'public', 'js', 'pages', file)), `${file} does not show a section past the tabs`);
    }
    const links = [read(root, 'server', 'lib', 'integrations', 'notices.js'), read(root, 'server', 'lib', 'approvals', 'integrations.js')].join('\n');
    const targets = [...links.matchAll(/\/integrations(?:\?[^#'`]*)?#([a-z]+)/g)].map((m) => m[1]);
    assert.ok(targets.length >= 2, 'notices and approvals link to a section');
    for (const name of targets) assert.ok(page.tabs.some((t) => t.dataset.view === name), `the link #${name} names a tab`);
  });

  await check('docs 52: choosing a connections tab or opening /integrations#section shows that one section only, marks its tab and keeps the address in step', async () => {
    const page = integrationsPage(read(root, 'views', 'integrations.html'));
    assert.equal(page.tabs.length, 4, 'four tabs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-hardening-docs-'));
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
      fs.mkdirSync(path.join(dir, 'pages'));
      fs.mkdirSync(path.join(dir, 'core'));
      fs.copyFileSync(path.join(root, 'public', 'js', 'pages', 'office-tabs.js'), path.join(dir, 'pages', 'office-tabs.js'));
      fs.mkdirSync(path.join(dir, 'components'));
      fs.copyFileSync(path.join(root, 'public', 'js', 'components', 'table-cards.js'), path.join(dir, 'components', 'table-cards.js'));
      fs.writeFileSync(path.join(dir, 'core', 'dom.js'), 'export const $ = (sel) => globalThis.__page.byId.get(sel.slice(1)); export const h = () => ({});');
      fs.writeFileSync(path.join(dir, 'core', 'i18n.js'), 'export const t = (k) => k;');
      fs.writeFileSync(path.join(dir, 'core', 'errors.js'), 'export const errorText = (e) => String(e && e.message);');
      fs.writeFileSync(path.join(dir, 'core', 'page-message.js'), 'export const tell = () => {};');
      fs.writeFileSync(path.join(dir, 'core', 'page-load.js'), 'export const startWaiting = () => () => {}; export const problemBox = () => ({});');
      const loaded = [];
      globalThis.__page = page;
      const saved = { document: globalThis.document, location: globalThis.location, history: globalThis.history };
      const loc = { hash: '#webhooks' };
      globalThis.location = loc;
      globalThis.history = { replaceState: (_s, _t, url) => { loc.hash = url.slice(url.indexOf('#')); } };
      globalThis.document = {
        querySelectorAll: (sel) => {
          if (sel === '.ig-view') return page.views;
          if (sel === '#ig-tabs [role="tab"]') return page.tabs;
          return [];
        },
      };
      try {
        const { setUpTabs } = await import(pathToFileURL(path.join(dir, 'pages', 'office-tabs.js')).href);
        const views = Object.fromEntries(['keys', 'webhooks', 'docs', 'settings'].map((n) => [n, async () => { loaded.push(n); }]));
        const show = setUpTabs('ig', 'integrations', ['keys', 'webhooks', 'docs', 'settings'], views);
        const state = () => ({
          shown: page.views.filter((v) => !v.hidden).map((v) => v.id),
          selected: page.tabs.filter((t) => t.attrs['aria-selected'] === 'true').map((t) => t.dataset.view),
        });
        await show();
        assert.deepEqual(state(), { shown: ['ig-view-webhooks'], selected: ['webhooks'] }, 'a deep link opens its tab');
        assert.ok(page.tabs.every((t) => !t.hidden), 'every tab shows for a manager');
        const docs = page.tabs.find((t) => t.dataset.view === 'docs');
        for (const fn of docs.listeners.click) fn();
        await new Promise((r) => setImmediate(r));
        assert.equal(loc.hash, '#docs', 'the address follows the chosen tab');
        assert.deepEqual(state(), { shown: ['ig-view-docs'], selected: ['docs'] });
        loc.hash = '#nonsense';
        await show();
        assert.deepEqual(state(), { shown: ['ig-view-keys'], selected: ['keys'] }, 'an unknown section opens the first tab');
        assert.deepEqual(loaded, ['webhooks', 'docs', 'keys'], 'each tab loads when it is shown');
      } finally {
        Object.assign(globalThis, saved);
        delete globalThis.__page;
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('perf: style sheets, scripts and the language files are sent compressed (brotli, else gzip) when the browser accepts it, with Vary: Accept-Encoding, and the same file is still 304 when unchanged', async () => {
    const { sendFile } = require(path.join(root, 'server', 'lib', 'static.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-hardening-static-'));
    try {
      const text = JSON.stringify(Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`key.${i}`, `ข้อความตัวอย่างที่ ${i} sample text ${i}`])));
      fs.writeFileSync(path.join(dir, 'big.json'), text);
      fs.writeFileSync(path.join(dir, 'small.css'), 'a{color:red}');
      fs.writeFileSync(path.join(dir, 'pic.png'), Buffer.alloc(5000, 7));
      await withServer(async (req, res) => {
        if (!(await sendFile(req, res, path.join(dir, req.url.slice(1))))) {
          res.writeHead(404);
          res.end();
        }
      }, async (port) => {
        const br = await get(port, 'big.json', { 'Accept-Encoding': 'gzip, deflate, br' });
        assert.equal(br.status, 200);
        assert.equal(br.headers['content-encoding'], 'br');
        assert.match(String(br.headers.vary), /Accept-Encoding/i);
        assert.equal(Number(br.headers['content-length']), br.body.length);
        assert.ok(br.body.length < text.length / 3, `compressed to ${br.body.length} of ${Buffer.byteLength(text)} bytes`);
        assert.equal(zlib.brotliDecompressSync(br.body).toString('utf8'), text);
        assert.equal(br.headers['content-type'], 'application/json; charset=utf-8');
        const gz = await get(port, 'big.json', { 'Accept-Encoding': 'br;q=0, gzip' });
        assert.equal(gz.headers['content-encoding'], 'gzip');
        assert.equal(zlib.gunzipSync(gz.body).toString('utf8'), text);
        assert.equal(gz.headers.etag, br.headers.etag, 'one weak tag for every encoding of the same file');
        const plain = await get(port, 'big.json');
        assert.equal(plain.headers['content-encoding'], undefined, 'no Accept-Encoding: sent as it is');
        assert.match(String(plain.headers.vary), /Accept-Encoding/i);
        assert.equal(plain.body.toString('utf8'), text);
        const refused = await get(port, 'big.json', { 'Accept-Encoding': 'identity, *;q=0' });
        assert.equal(refused.headers['content-encoding'], undefined);
        const head = await get(port, 'big.json', { 'Accept-Encoding': 'br' }, 'HEAD');
        assert.equal(head.body.length, 0);
        assert.equal(head.headers['content-length'], br.headers['content-length']);
        const again = await get(port, 'big.json', { 'Accept-Encoding': 'br', 'If-None-Match': br.headers.etag });
        assert.equal(again.status, 304);
        assert.match(String(again.headers.vary), /Accept-Encoding/i);
        const small = await get(port, 'small.css', { 'Accept-Encoding': 'br' });
        assert.equal(small.headers['content-encoding'], undefined, 'a tiny file is not worth compressing');
        const pic = await get(port, 'pic.png', { 'Accept-Encoding': 'br' });
        assert.equal(pic.headers['content-encoding'], undefined, 'pictures are already compressed');
        assert.equal(pic.headers.vary, undefined);
        fs.writeFileSync(path.join(dir, 'big.json'), `${text} `);
        const changed = await get(port, 'big.json', { 'Accept-Encoding': 'br' });
        assert.notEqual(changed.headers.etag, br.headers.etag);
        assert.equal(zlib.brotliDecompressSync(changed.body).toString('utf8'), `${text} `, 'a changed file is compressed again, never an old copy');
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await perfFirstPaintChecks({ check, root });

  await check('perf: check-web-vitals.mjs measures LCP and CLS of the main pages against the budgets (CLS 0.1, LCP 2.5 s on a slow phone) and, without SCX_PW_DIR, stops with a message and starts no server', () => {
    const tool = read(root, 'scripts', 'check-web-vitals.mjs');
    for (const url of ['/login', '/home', '/hub', '/request', '/status', '/grades']) assert.ok(tool.includes(`url: '${url}'`), url);
    assert.match(tool, /const LCP_BUDGET = 2500;/);
    assert.match(tool, /const CLS_BUDGET = 0\.1;/);
    assert.match(tool, /width: 390, height: 844/);
    assert.match(tool, /width: 1280, height: 800/);
    assert.match(tool, /process\.exit\(over \? 1 : 0\)/, 'a page over the CLS budget fails the run');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-vitals-check-'));
    try {
      const env = { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
      delete env.SCX_PW_DIR;
      const res = require('node:child_process').spawnSync(process.execPath, [path.join(root, 'scripts', 'check-web-vitals.mjs')], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
      assert.equal(res.status, 2, res.stderr);
      assert.match(res.stderr, /SCX_PW_DIR/);
      assert.deepEqual(fs.readdirSync(tmp), []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

const unescape = (v) => v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const cardsIn = (html, id) => {
  const m = new RegExp(`<ul class="doc-list" id="${id}"[^>]*>([\\s\\S]*?)</ul>`).exec(html);
  return m ? [...m[1].matchAll(/<li class="([^"]*)"[^>]*><\/li>/g)].map((x) => x[1]) : null;
};

async function perfFirstPaintChecks({ check, root }) {
  const { startServer } = require('./bug-hunt-a');
  const dicts = { en: JSON.parse(read(root, 'public', 'i18n', 'en.json')), th: JSON.parse(read(root, 'public', 'i18n', 'th.json')) };
  const s = await startServer(root);
  try {
    await check('perf CLS: the document library arrives with its category buttons, its labels and loading bars the size of a document card, so nothing below them moves when the list loads (CLS was 0.63 on a phone)', async () => {
      await s.as('64000001', 'scholaryx-demo');
      const { categories } = (await s.call('GET', '/api/categories')).data;
      assert.ok(categories.length >= 3, 'the sample has categories');
      for (const lang of ['th', 'en']) {
        const dict = dicts[lang];
        const r = await s.call('GET', '/hub', undefined, { Cookie: `${s.jar.cookie}; scx_lang=${lang}` });
        assert.equal(r.status, 200);
        const html = r.data;
        assert.match(html, new RegExp(`<h1 class="topbar__title" data-i18n="hub.pageTitle">${dict['hub.pageTitle']}</h1>`), `${lang}: the page title is in the HTML`);
        assert.match(html, /<input type="search" id="search"[^>]*placeholder="[^"]+"/, `${lang}: the search box has its hint`);
        for (const key of ['hub.categories', 'hub.popular', 'hub.allDocs', 'hub.toForms']) assert.ok(html.includes(`data-i18n="${key}">${dict[key]}<`), `${lang}: ${key} is filled in`);
        const bar = /<div class="chips" id="cat-list">([\s\S]*?)<\/div>/.exec(html);
        assert.ok(bar, `${lang}: the category bar is there`);
        const chips = [...bar[1].matchAll(/<button type="button" class="chip" aria-pressed="(true|false)" data-id="([^"]*)"><svg class="icon" aria-hidden="true"><use href="\/assets\/icons\.svg#([a-z0-9-]+)"\/><\/svg>([^<]*)<\/button>/g)]
          .map((m) => ({ pressed: m[1] === 'true', id: m[2], icon: m[3], name: unescape(m[4]) }));
        assert.deepEqual(chips.map((c) => c.id), ['', ...categories.map((c) => c.id)], `${lang}: one button per category after "All", in the list's order`);
        assert.deepEqual(chips.map((c) => c.name), [dict['common.all'], ...categories.map((c) => c.name[lang] || c.name.en || c.name.th)], `${lang}: each named in the page language`);
        assert.deepEqual(chips.map((c) => c.pressed), chips.map((_, i) => i === 0), `${lang}: "All" is chosen`);
        assert.deepEqual(cardsIn(html, 'popular-list'), Array(3).fill('skeleton skeleton--card'), `${lang}: three card-sized bars for the three most used`);
        assert.deepEqual(cardsIn(html, 'doc-list'), Array(4).fill('skeleton skeleton--card'), `${lang}: card-sized bars for the list`);
      }
      const pick = categories[1].id;
      const one = (await s.call('GET', `/hub?category=${encodeURIComponent(pick)}`)).data;
      assert.match(one, new RegExp(`aria-pressed="true" data-id="${pick}"`), 'a category address arrives with that button chosen');
      assert.match(one, /<section id="popular-section" hidden/, 'and without the "most used" block, which the script hides there too');
      const css = read(root, 'public', 'css', 'components', 'doc-card.css');
      const phone = /^\.doc-list > \.skeleton--card \{ height: ([\d.]+)rem; \}/m.exec(css);
      const wide = /@media \(min-width: 560px\) \{(?:[^{}]*\{[^{}]*\})*?\s*\.doc-list > \.skeleton--card \{ height: ([\d.]+)rem; \}/.exec(css);
      assert.ok(phone && wide, 'a card-sized bar for narrow and for wide screens');
      assert.ok(Number(phone[1]) > Number(wide[1]), 'a card is taller on a phone, where its buttons go on a second line');
      const js = read(root, 'public', 'js', 'pages', 'hub.js');
      assert.match(js, /skeletons\(3, 'card'\)/, 'the script shows the same three bars while it loads the most used');
      assert.match(js, /skeletons\(4, 'card'\)/, 'and the same four bars for the list');
    });

    await check('perf CLS/LCP: every label of an app page is in the HTML in the visitor\'s language (text, hints and names), so the first paint already shows it and the script changes nothing', async () => {
      const { withText } = require(path.join(root, 'server', 'lib', 'first-paint.js'));
      const filled = withText('<p data-i18n="x.a"></p><input data-i18n-placeholder="x.b"><nav data-i18n-label="x.c" aria-label="kept"></nav><span data-i18n="x.d" data-i18n-lines="x.a"></span>', { 'x.a': '<b>&"', 'x.b': 'Hint "q"', 'x.c': 'C' });
      assert.equal(filled, '<p data-i18n="x.a">&lt;b&gt;&amp;&quot;</p><input data-i18n-placeholder="x.b" placeholder="Hint &quot;q&quot;"><nav data-i18n-label="x.c" aria-label="kept"></nav><span data-i18n="x.d" data-i18n-lines="x.a"></span>', 'text is escaped; a name already there and lines built by the script are left alone');
      for (const lang of ['th', 'en']) {
        const html = (await s.call('GET', `/login?lang=${lang}`, undefined, { Cookie: '' })).data;
        const keys = [...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]);
        assert.ok(keys.length >= 5, 'the sign-in page has labels');
        const empty = [...html.matchAll(/<([a-z0-9-]+)\s[^<>]*data-i18n="([^"]+)"(?![^<>]*data-i18n-lines)[^<>]*><\/\1>/g)].map((m) => m[2]).filter((k) => dicts[lang][k] !== '');
        assert.deepEqual(empty, [], `${lang}: no label waits for the script`);
        for (const m of html.matchAll(/data-i18n="([^"]+)"[^<>]*>([^<]*)</g)) assert.equal(unescape(m[2]), dicts[lang][m[1]] ?? m[1], `${lang}: ${m[1]}`);
        for (const m of html.matchAll(/<[a-z]+[^<>]*data-i18n-placeholder="([^"]+)"[^<>]*>/g)) assert.ok(m[0].includes(`placeholder="${dicts[lang][m[1]].replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`), `${lang}: hint ${m[1]}`);
      }
    });

    await check('perf LCP: the page names the one font its first screen needs as a preload, the fonts never swap in late and move text (font-display: optional) and are kept a year, while style sheets are still checked each time', async () => {
      const css = read(root, 'public', 'css', 'base', 'fonts.css');
      const faces = css.split('@font-face').slice(1);
      assert.ok(faces.length >= 4);
      for (const face of faces) assert.match(face, /font-display: optional;/);
      for (const lang of ['th', 'en']) {
        const html = (await s.call('GET', `/login?lang=${lang}`, undefined, { Cookie: '' })).data;
        const preloads = [...html.matchAll(/<link rel="preload" href="(\/assets\/fonts\/[a-z0-9-]+\.woff2)" as="font" type="font\/woff2" crossorigin>/g)].map((m) => m[1]);
        assert.ok(preloads.length >= 1 && preloads.length <= 2, `${lang}: one or two fonts are preloaded, not all ${faces.length}`);
        assert.ok(html.indexOf(preloads[0]) < html.indexOf('/css/base/fonts.css'), 'before the font style sheet');
        for (const href of preloads) {
          assert.ok(css.includes(`url(${href})`), `${href} is a font the page uses`);
          const face = faces.find((f) => f.includes(`url(${href})`));
          assert.match(face, /font-weight: 400;/, 'the body text weight');
          assert.match(face, lang === 'th' ? /U\+0E01-0E5B/ : /U\+0000-00FF/, `${lang}: the letters of the page language`);
          const r = await s.call('GET', href);
          assert.equal(r.status, 200);
          assert.equal(r.headers.get('content-type'), 'font/woff2');
          assert.match(String(r.headers.get('cache-control')), /max-age=31536000/);
          assert.match(String(r.headers.get('cache-control')), /immutable/);
        }
        assert.ok(!/rel="preload"[^>]*\/i18n\/[a-z]{2,3}\.json/.test(html), 'the large word list is not preloaded ahead of the style sheets');
        const own = /<link rel="preload" href="\/i18n\/page\/[^"]+"/.exec(html);
        assert.ok(own, `${lang}: the page's own short word list is named instead`);
        assert.ok(own.index > Math.max(...[...html.matchAll(/<link rel="stylesheet"/g)].map((m) => m.index)), `${lang}: and only after the style sheets`);
      }
      assert.equal((await s.call('GET', '/css/base/fonts.css')).headers.get('cache-control'), 'no-cache', 'a style sheet is still checked each time');
      assert.equal((await s.call('GET', '/assets/logo.svg')).headers.get('cache-control'), 'no-cache', 'and so is the logo');
    });

    await check('perf LCP: the page script\'s modules are fetched side by side once the page has shown, instead of one level of imports after another', async () => {
      const { pageModules } = require(path.join(root, 'server', 'lib', 'first-paint.js'));
      await s.as('64000001', 'scholaryx-demo');
      const html = (await s.call('GET', '/hub')).data;
      const tag = /<script type="module" src="\/js\/core\/lazy\.js\?page=hub&amp;v=[A-Za-z0-9_-]{16}" data-modules="([^"]+)"><\/script>/.exec(html);
      assert.ok(tag, 'the page lists its modules on the loader');
      const listed = tag[1].split(' ');
      assert.deepEqual(listed, pageModules(path.join(root, 'public'), 'hub'));
      for (const want of ['/js/core/boot.js', '/js/core/i18n.js', '/js/components/doc-card.js', '/js/components/request-contact.js']) assert.ok(listed.includes(want), `${want} (imported ${want.includes('request-contact') ? 'four levels down' : 'directly or by boot'})`);
      assert.ok(!listed.includes('/js/core/image-webp.js'), 'a module loaded only when needed is not fetched ahead');
      for (const href of listed) assert.ok(fs.existsSync(path.join(root, 'public', href)), `${href} exists`);
      const lazy = read(root, 'public', 'js', 'core', 'lazy.js');
      assert.match(lazy, /link\.rel = 'modulepreload'/);
      assert.match(lazy, /prefetchText\(\)/, 'the word list starts downloading with the page script, not after it');
    });

    await check('perf LCP: the word list of the page language is downloaded once, started early, and used when the page sets up its language', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-hardening-i18n-'));
      const saved = { document: globalThis.document, location: globalThis.location, fetch: globalThis.fetch, CSSStyleSheet: globalThis.CSSStyleSheet };
      try {
        fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
        for (const f of ['i18n.js', 'app-shell.js']) fs.copyFileSync(path.join(root, 'public', 'js', 'core', f), path.join(dir, f));
        const attrs = { lang: 'th', 'data-langs': 'en th' };
        const root2 = { dataset: {}, getAttribute: (n) => attrs[n] ?? null, hasAttribute: (n) => n in attrs, set lang(v) { attrs.lang = v; }, get lang() { return attrs.lang; } };
        globalThis.document = { documentElement: root2, cookie: '', adoptedStyleSheets: [], querySelectorAll: () => [] };
        globalThis.CSSStyleSheet = class { replaceSync() {} };
        globalThis.location = { search: '', href: 'http://x/hub' };
        const asked = [];
        globalThis.fetch = async (url) => {
          asked.push(url);
          return { json: async () => ({ 'hub.pageTitle': 'คลังเอกสาร' }) };
        };
        const m = await import(pathToFileURL(path.join(dir, 'i18n.js')).href);
        m.prefetchText();
        m.prefetchText();
        assert.deepEqual(asked, ['/i18n/th.json'], 'the download starts before the page script sets up its language');
        await m.initI18n('th', { default: 'th', enabled: ['th', 'en'] });
        assert.deepEqual(asked, ['/i18n/th.json'], 'and is not downloaded a second time');
        assert.equal(m.t('hub.pageTitle'), 'คลังเอกสาร');
      } finally {
        Object.assign(globalThis, saved);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  } finally {
    s.stop();
  }
}

module.exports = { hardeningDocsChecks };
