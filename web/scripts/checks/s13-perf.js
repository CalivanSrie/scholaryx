'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const read = (root, ...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const KEY_LITERAL = /(['"`])([a-z][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)+)\1/g;
const TEMPLATE_PREFIX = /`([a-z][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.)\$\{/g;
const JOINED_PREFIX = /(['"])([a-z][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*\.)\1\s*\+/g;
const ATTR_KEY = /\sdata-i18n(?:-label|-placeholder|-field)?="([^"]+)"/g;
const COMPUTED_IMPORTS = ['core/lazy.js', 'pages/admissions-office.js', 'pages/privacy-office.js', 'pages/privacy.js'];

function viewsOf(root) {
  return fs.readdirSync(path.join(root, 'views')).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5)).sort();
}

function modulesOf(root, view) {
  const jsDir = path.join(root, 'public', 'js');
  const html = read(root, 'views', `${view}.html`);
  const page = (/lazy\.js\?page=([a-z-]+)/.exec(html) || [])[1];
  if (!page) return [];
  const start = path.join(jsDir, 'pages', `${page}.js`);
  const queue = [start, ...[...html.matchAll(/data-module="([^"]+)"/g)].map((m) => path.resolve(path.dirname(start), m[1]))];
  const seen = new Set();
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file) || !fs.existsSync(file)) continue;
    seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    const specs = [
      ...[...src.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)].map((m) => m[1]),
      ...[...src.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]),
      ...[...src.matchAll(/['"](\.{1,2}\/[a-z0-9/_-]+\.js)['"]/g)].map((m) => m[1]),
    ];
    for (const spec of specs) queue.push(path.resolve(path.dirname(file), spec));
  }
  return [...seen];
}

function usedBy(root, view, dict) {
  const keys = Object.keys(dict);
  const literal = new Set();
  const prefixes = new Set();
  const html = read(root, 'views', `${view}.html`);
  for (const m of html.matchAll(ATTR_KEY)) if (Object.hasOwn(dict, m[1])) literal.add(m[1]);
  for (const file of modulesOf(root, view)) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(KEY_LITERAL)) if (Object.hasOwn(dict, m[2])) literal.add(m[2]);
    for (const m of src.matchAll(TEMPLATE_PREFIX)) prefixes.add(m[1]);
    for (const m of src.matchAll(JOINED_PREFIX)) prefixes.add(m[1]);
  }
  for (const p of prefixes) for (const k of keys) if (k.startsWith(p)) literal.add(k);
  return literal;
}

function stubBrowser({ lang, pageText, files }) {
  const asked = [];
  const root = {
    lang,
    attrs: { lang, 'data-langs': 'th en' },
    dataset: {},
    hasAttribute(name) { return Object.hasOwn(this.attrs, name); },
    getAttribute(name) { return this.attrs[name] ?? null; },
  };
  const link = { getAttribute: (name) => (name === 'href' ? pageText : null) };
  const saved = {};
  const set = (name, value) => {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };
  set('document', {
    documentElement: root,
    cookie: '',
    adoptedStyleSheets: [],
    querySelector: (sel) => (sel === 'link[rel="preload"][as="fetch"][href^="/i18n/page/"]' && pageText ? link : null),
    querySelectorAll: () => [],
  });
  set('location', { search: '', href: 'http://localhost/home', protocol: 'http:' });
  set('CSSStyleSheet', class { replaceSync() {} });
  set('fetch', async (href) => {
    asked.push(String(href));
    const body = files[String(href)];
    return { ok: Boolean(body), status: body ? 200 : 404, json: async () => JSON.parse(JSON.stringify(body || {})) };
  });
  const restore = () => {
    for (const [name, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  };
  return { asked, restore };
}

async function s13PerfChecks({ check, root }) {
  const dicts = { th: JSON.parse(read(root, 'public', 'i18n', 'th.json')), en: JSON.parse(read(root, 'public', 'i18n', 'en.json')) };

  await check('s13 perf: every app page gets a word list of its own with every text key its page, its scripts and the modules they load use (the whole list was 101 KB compressed on every page)', () => {
    const { createPageText } = require(path.join(root, 'server', 'lib', 'page-text.js'));
    const { createDictionaries } = require(path.join(root, 'server', 'lib', 'landing-page.js'));
    const pageText = createPageText({ publicDir: path.join(root, 'public'), viewsDir: path.join(root, 'views'), dictionaries: createDictionaries(path.join(root, 'public')) });
    const views = viewsOf(root);
    assert.ok(views.length >= 70, `${views.length} views`);
    const wholeBytes = { th: zlib.brotliCompressSync(Buffer.from(JSON.stringify(dicts.th))).length, en: zlib.brotliCompressSync(Buffer.from(JSON.stringify(dicts.en))).length };
    for (const view of views) {
      for (const lang of ['th', 'en']) {
        const entry = pageText.forView(view, lang);
        assert.ok(entry, `${view} ${lang} has a word list`);
        const text = JSON.parse(entry.body.toString('utf8'));
        for (const [key, value] of Object.entries(text)) assert.equal(value, dicts[lang][key], `${view} ${lang}: ${key} is the same words as in the whole list`);
        const lacking = [...usedBy(root, view, dicts[lang])].filter((k) => !Object.hasOwn(text, k));
        assert.deepEqual(lacking, [], `${view} ${lang}: keys its scripts use but its word list lacks`);
        const packed = zlib.brotliCompressSync(entry.body).length;
        assert.ok(packed < wholeBytes[lang] * 0.4, `${view} ${lang}: ${packed} bytes compressed, the whole list is ${wholeBytes[lang]}`);
      }
    }
  });

  await check('s13 perf: a script that loads a module from a computed address names every module it may load, so their words are in the page\'s list', () => {
    const jsDir = path.join(root, 'public', 'js');
    const computed = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.js') && /\bimport\s*\(\s*(?!['"])[^)]/.test(fs.readFileSync(p, 'utf8'))) computed.push(path.relative(jsDir, p).split(path.sep).join('/'));
      }
    };
    walk(jsDir);
    assert.deepEqual(computed.sort(), COMPUTED_IMPORTS, 'a new computed import(): list its modules as \'./name.js\' strings or data-module in its view, then add it here');
    const privacy = modulesOf(root, 'privacy').map((f) => path.basename(f));
    for (const m of read(root, 'public', 'js', 'pages', 'privacy-parts.js').matchAll(/module: '\.\/([a-z-]+\.js)'/g)) assert.ok(privacy.includes(m[1]), `privacy loads ${m[1]}`);
    for (const view of ['admissions-office', 'privacy-office']) {
      const loaded = modulesOf(root, view).map((f) => path.basename(f));
      for (const m of read(root, 'views', `${view}.html`).matchAll(/data-module="\.\/([a-z-]+\.js)"/g)) assert.ok(loaded.includes(m[1]), `${view} loads ${m[1]}`);
    }
  });

  await check('s13 perf: a page\'s word list follows its modules, prefixes and named modules, and gets a new address when its words change', () => {
    const { createPageText } = require(path.join(root, 'server', 'lib', 'page-text.js'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13-perf-'));
    try {
      const pub = path.join(tmp, 'public');
      const viewsDir = path.join(tmp, 'views');
      fs.mkdirSync(path.join(pub, 'js', 'pages'), { recursive: true });
      fs.mkdirSync(path.join(pub, 'js', 'core'), { recursive: true });
      fs.mkdirSync(path.join(pub, 'i18n'), { recursive: true });
      fs.mkdirSync(viewsDir);
      const dict = { 'a.title': 'A', 'a.kind.one': '1', 'a.kind.two': '2', 'b.used': 'B', 'c.part': 'C', 'd.tab': 'D', 'e.attr': 'E', 'z.unused': 'Z', 'z.other.x': 'X' };
      fs.writeFileSync(path.join(pub, 'i18n', 'th.json'), JSON.stringify(dict));
      fs.writeFileSync(path.join(viewsDir, 'x.html'), '<p data-i18n="e.attr"></p><button data-module="./x-tab.js"></button><script type="module" src="/js/core/lazy.js?page=x"></script>');
      fs.writeFileSync(path.join(pub, 'js', 'pages', 'x.js'), "import { y } from '../core/y.js';\nconst PARTS = [{ module: './x-part.js' }];\nt('a.title');\nt(`a.kind.${k}`);\n");
      fs.writeFileSync(path.join(pub, 'js', 'core', 'y.js'), "export const y = () => t('b.used');\n");
      fs.writeFileSync(path.join(pub, 'js', 'pages', 'x-part.js'), "t('c.part');\n");
      fs.writeFileSync(path.join(pub, 'js', 'pages', 'x-tab.js'), "t('d.tab');\n");
      const dictionaries = () => JSON.parse(fs.readFileSync(path.join(pub, 'i18n', 'th.json'), 'utf8'));
      const pageText = createPageText({ publicDir: pub, viewsDir, dictionaries });
      const first = pageText.forView('x', 'th');
      assert.deepEqual(Object.keys(JSON.parse(first.body)), ['a.kind.one', 'a.kind.two', 'a.title', 'b.used', 'c.part', 'd.tab', 'e.attr']);
      assert.equal(pageText.addressOf('x', 'th'), `/i18n/page/x.th.json?v=${first.version}`);
      assert.equal(pageText.forView('x', 'en'), null, 'no list for a language without words');
      assert.equal(pageText.forView('nope', 'th'), null);
      assert.equal(pageText.forView('../x', 'th'), null);
      const later = new Date(Date.now() + 5000);
      fs.writeFileSync(path.join(pub, 'js', 'core', 'y.js'), "export const y = () => t('b.used') + t('z.unused');\n");
      fs.utimesSync(path.join(pub, 'js', 'core', 'y.js'), later, later);
      const second = pageText.forView('x', 'th');
      assert.ok(Object.hasOwn(JSON.parse(second.body), 'z.unused'), 'a key added to a module is in the list at once');
      assert.notEqual(second.version, first.version, 'and the address changes, so no browser keeps the old list');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('s13 perf: the browser asks for the page\'s own word list first and fetches the whole list only when a key is missing from it, then shows the missing words', async () => {
    const pageText = '/i18n/page/home.th.json?v=abc';
    const files = { [pageText]: { 'a.b': 'AB' }, '/i18n/th.json': { 'a.b': 'AB', 'c.d': 'CD' } };
    const stub = stubBrowser({ lang: 'th', pageText, files });
    try {
      const i18n = await import(`${pathToFileURL(path.join(root, 'public', 'js', 'core', 'i18n.js')).href}?s13=${Date.now()}`);
      i18n.prefetchText();
      await i18n.initI18n('th', { list: [{ code: 'th', native: 'ไทย' }, { code: 'en', native: 'English' }], default: 'th' });
      assert.deepEqual(stub.asked, [pageText], 'only the page\'s own list at first');
      assert.equal(i18n.t('a.b'), 'AB');
      assert.equal(i18n.t('c.d'), 'c.d', 'a missing key shows as itself for the moment');
      assert.deepEqual(await i18n.missingText(), ['c.d'], 'and is reported as missing from the page\'s list');
      assert.equal(i18n.t('c.d'), 'CD', 'then the whole list fills it in');
      assert.deepEqual(stub.asked, [pageText, '/i18n/th.json']);
      i18n.t('x.not.anywhere');
      assert.equal(stub.asked.length, 2, 'the whole list is fetched once at most');
    } finally {
      stub.restore();
    }
  });

  const { startServer } = require('./bug-hunt-a');
  const s = await startServer(root);
  try {
    await check('s13 perf: the page names its word list, branding and account as early fetches after its style sheets; the list is compressed, kept a year at its versioned address and checked again at a plain one', async () => {
      await s.as('64000001', 'scholaryx-demo');
      const html = (await s.call('GET', '/home', undefined, { Cookie: `${s.jar.cookie}; scx_lang=th` })).data;
      const tag = /<link rel="preload" href="(\/i18n\/page\/home\.th\.json\?v=[A-Za-z0-9_-]+)" as="fetch" crossorigin>/.exec(html);
      assert.ok(tag, 'the page names its own word list');
      const href = tag[1];
      assert.ok(html.indexOf(href) < html.indexOf('/js/core/lazy.js?page=home'), 'before the page script, which reads it from there');
      const preloads = [...html.matchAll(/<link rel="preload" href="([^"]+)" as="fetch" crossorigin>/g)].map((m) => m[1]);
      assert.deepEqual(preloads, [href, '/api/branding', '/api/me', '/api/home']);
      const lastSheet = Math.max(...[...html.matchAll(/<link rel="stylesheet" href="[^"]+">/g)].map((m) => m.index));
      assert.ok(html.indexOf(href) > lastSheet, 'after every style sheet');
      assert.ok(!/rel="preload"[^>]*\/i18n\/[a-z]{2,3}\.json/.test(html), 'the whole list is never preloaded');
      const got = await fetch(s.base + href, { headers: { 'Accept-Encoding': 'br' } });
      assert.equal(got.status, 200);
      assert.equal(got.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal(got.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      assert.match(String(got.headers.get('vary')), /Accept-Encoding/);
      const etag = got.headers.get('etag');
      assert.match(String(etag), /^"[A-Za-z0-9_-]+"$/);
      const text = await got.json();
      assert.equal(text['home.pageTitle'], dicts.th['home.pageTitle']);
      assert.ok(Object.keys(text).length < Object.keys(dicts.th).length / 4, `${Object.keys(text).length} keys`);
      const again = await fetch(s.base + href, { headers: { 'If-None-Match': etag } });
      assert.equal(again.status, 304);
      for (const plain of ['/i18n/page/home.th.json', '/i18n/page/home.th.json?v=old']) {
        const r = await fetch(s.base + plain);
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('cache-control'), 'no-cache', `${plain} is checked again each time`);
      }
      for (const bad of ['/i18n/page/nope.th.json', '/i18n/page/home.xx.json', '/i18n/page/..%2fhome.th.json', '/i18n/page/home.th.js', '/i18n/page/HOME.th.json']) {
        assert.equal((await fetch(s.base + bad)).status, 404, bad);
      }
      const signedOut = (await s.call('GET', '/login?lang=en', undefined, { Cookie: '' })).data;
      const outPreloads = [...signedOut.matchAll(/<link rel="preload" href="([^"]+)" as="fetch" crossorigin>/g)].map((m) => m[1]);
      assert.equal(outPreloads.length, 2, outPreloads.join(' '));
      assert.match(outPreloads[0], /^\/i18n\/page\/login\.en\.json\?v=/);
      assert.equal(outPreloads[1], '/api/branding', 'a signed-out page does not ask for the account');
    });

    await check('s13 perf: while a page is still filling in, its credit line is kept out and an empty phone menu bar keeps its height, so neither moves the page once its data arrives', async () => {
      await s.as('64000001', 'scholaryx-demo');
      const html = (await s.call('GET', '/grades')).data;
      const sheet = /<link rel="stylesheet" href="\/css\/base\/loading\.css\?v=[A-Za-z0-9_-]{16}">/;
      assert.match(html, sheet);
      const sheets = [...html.matchAll(/<link rel="stylesheet" href="([^"?]+)(?:\?v=[A-Za-z0-9_-]{16})?">/g)].map((m) => m[1]);
      assert.equal(sheets[sheets.length - 1], '/css/base/loading.css', 'after the page\'s own style sheets');
      const css = read(root, 'public', 'css', 'base', 'loading.css');
      assert.match(css, /html:not\(\[data-page-settled\]\) \.app-powered \{ display: none; \}/);
      assert.match(css, /\.app-nav:empty \{ min-height: calc\(var\(--tabbar-h\) \+ env\(safe-area-inset-bottom\)\); \}/);
      const boot = read(root, 'public', 'js', 'core', 'boot.js');
      assert.match(boot, /root\.dataset\.pageSettled = '1'/);
      assert.match(read(root, 'public', 'js', 'core', 'lazy.js'), /dataset\.pageSettled = '1'/, 'a page whose script failed still shows its credit');
      const r = await fetch(`${s.base}/css/base/loading.css`);
      assert.equal(r.status, 200);
    });
    await check('s13 perf: a page that fills in by parts keeps them out of sight until its data has arrived, then shows them in place, so nothing visible moves (CLS was 0.78 on /profile, 0.48 on /feedback-send, 0.37 on /system-health on a phone)', async () => {
      const { HOLD_VIEWS, HOLD_FROM, withHold } = require(path.join(root, 'server', 'lib', 'first-paint.js'));
      for (const view of HOLD_VIEWS) {
        const html = read(root, 'views', `${view}.html`);
        assert.ok(html.includes('<main class="app-main">'), `${view} has the main area to hold`);
        assert.ok(withHold(html, view).includes('<main class="app-main" data-hold>'), view);
      }
      for (const [view, from] of Object.entries(HOLD_FROM)) {
        const html = read(root, 'views', `${view}.html`);
        assert.ok(html.includes(from), `${view} still has the part to hold from`);
        assert.equal(withHold(html, view).split(' data-hold-from').length, 2, `${view}: one part`);
      }
      await s.as('teacher-001', 'scholaryx-teacher');
      assert.ok((await s.call('GET', '/profile')).data.includes('<main class="app-main" data-hold>'));
      await s.as('64000001', 'scholaryx-demo');
      assert.ok((await s.call('GET', '/home')).data.includes('<section aria-labelledby="shortcuts-title" id="shortcuts" data-hold-from>'));
      const plain = (await s.call('GET', '/request')).data;
      assert.ok(!/data-hold/.test(plain), 'a page whose parts do not move shows them at once');
      const css = read(root, 'public', 'css', 'base', 'loading.css');
      assert.match(css, /html:not\(\[data-page-settled\]\) \.app-main\[data-hold\] > :not\(\.topbar\)/);
      assert.match(css, /html:not\(\[data-page-settled\]\) \[data-hold-from\] ~ \*/);
      assert.match(css, /visibility: hidden;/, 'held parts keep their room, so showing them moves nothing either');
      const boot = read(root, 'public', 'js', 'core', 'boot.js');
      assert.match(boot, /const SETTLE_WAIT_MS = 3000;/, 'a page that keeps asking the server is shown after 3 seconds at most');
      assert.match(boot, /while \(callsWaiting\(\)\)/);
    });

    await check('s13 perf: the sign-in page arrives with the institution name and the sign-in options that are on (passkey, forgotten password, privacy notice), so the centred form does not move when its script shows them', async () => {
      const branding = (await s.call('GET', '/api/branding', undefined, { Cookie: '' })).data;
      for (const lang of ['th', 'en']) {
        const html = (await s.call('GET', `/login?lang=${lang}`, undefined, { Cookie: '' })).data;
        const inst = branding.institution || {};
        const name = lang === 'en' ? inst.name || inst.nameLocal : inst.nameLocal || inst.name;
        assert.ok(name, 'the sample has an institution name');
        assert.ok(html.includes(`<p class="auth__institution" data-brand="institution">${name.replace(/&/g, '&amp;')}</p>`), `${lang}: institution`);
        const shown = (id) => new RegExp(`id="${id}"(?![^<>]* hidden)[^<>]*>`).test(html);
        assert.equal(shown('btn-passkey'), branding.auth.passkey === true, `${lang}: passkey button as the branding says`);
        assert.equal(shown('login-or'), branding.auth.passkey === true || branding.auth.sso === true, `${lang}: the "or" line`);
        assert.equal(shown('forgot-row'), branding.auth.passwordReset === true, `${lang}: forgot password`);
        const notice = (await s.call('GET', '/api/privacy/notice?audience=everyone', undefined, { Cookie: '' })).status === 200;
        assert.equal(shown('privacy-notice-link'), notice, `${lang}: privacy notice link`);
      }
      const { loginParts, withInstitution } = require(path.join(root, 'server', 'lib', 'first-paint.js'));
      const view = read(root, 'views', 'login.html');
      const all = loginParts(view, { passkey: true, passwordReset: true, notice: true });
      for (const id of ['btn-passkey', 'login-or', 'forgot-row', 'privacy-notice-link']) assert.ok(new RegExp(`id="${id}"(?![^<>]* hidden)[^<>]*>`).test(all), `${id} can be shown`);
      assert.ok(new RegExp('id="btn-university"[^<>]* hidden>').test(all), 'the university button is left to the script (its check may call the identity provider)');
      assert.ok(withInstitution('<p class="auth__institution" data-brand="institution"></p>', { institution: { name: 'A & "B"', nameLocal: '' } }, 'th').includes('A &amp; &quot;B&quot;'), 'the name is escaped');
    });

    await check('s13 perf: text never jumps when a font arrives late: every font face is used only if it is there in time (font-display: optional), and the first screen\'s font is asked for first so it usually is', async () => {
      const css = read(root, 'public', 'css', 'base', 'fonts.css');
      const faces = css.split('@font-face').slice(1);
      assert.equal(faces.length, 16);
      for (const face of faces) assert.match(face, /font-display: optional;/);
      const html = (await s.call('GET', '/login?lang=th', undefined, { Cookie: '' })).data;
      assert.ok(/<link rel="preload" href="\/assets\/fonts\/ibm-plex-sans-thai-thai-400-normal\.woff2" as="font" type="font\/woff2" crossorigin>/.test(html));
    });
  } finally {
    s.stop();
  }

  await check('s13 perf: an app page downloads its script and modules right after its first paint, so they are ready when the page script starts (it waits until the browser is idle; /home on a slow phone 3.1 s → 2.3 s)', () => {
    const lazy = read(root, 'public', 'js', 'core', 'lazy.js');
    const early = /function fetchModules\(\) \{([\s\S]*?)\n\}/.exec(lazy);
    assert.ok(early, 'one function starts the downloads');
    assert.match(early[1], /\/js\/pages\/\$\{page\}\.js/, 'the page script itself too');
    assert.match(early[1], /link\.rel = 'modulepreload'/);
    assert.match(early[1], /if \(fetched\) return;/, 'once');
    assert.match(lazy, /requestAnimationFrame\(\(\) => setTimeout\(fetchModules, 0\)\);/, 'after the first paint, not before it');
    assert.match(lazy, /IDLE_WAIT_MS = 1500/, 'the page script still runs only when the browser is idle (decision 64)');
  });

  await check('s13 perf: check-web-vitals.mjs measures every app page, with a sign-in that opens it, and fails on a text key missing from a page\'s list', () => {
    const tool = read(root, 'scripts', 'check-web-vitals.mjs');
    assert.match(tool, /function appPages\(\)/);
    assert.match(tool, /const PAGES = \{/);
    for (const role of ['anon', 'student', 'teacher', 'staff', 'admin']) assert.match(tool, new RegExp(`\\b${role}:`), role);
    assert.match(tool, /--all-roles/);
    assert.match(tool, /missingText/);
    assert.match(tool, /over \+= lacking;/);
  });
}

module.exports = { s13PerfChecks };
