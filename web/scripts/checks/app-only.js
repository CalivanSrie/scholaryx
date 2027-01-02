'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');

const APP_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 ScholaryxApp/1';
const BROWSER_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const HTML = 'text/html,application/xhtml+xml';

async function loadShell(root, { userAgent, marked = false, marks = marked ? ['data-app'] : [], plugins = ['AppLauncher'], extra = {} }) {
  const source = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'app-shell.js'), 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-app-shell-'));
  const file = path.join(dir, 'app-shell.mjs');
  fs.writeFileSync(file, source);
  fs.writeFileSync(path.join(dir, 'app-files.js'), 'export const setUpAppFiles = () => {};\n');
  const listeners = {};
  const opened = [];
  const native = [];
  const attrs = new Set(marks);
  const stage = {
    navigator: { userAgent },
    location: { href: 'https://docs.uni.example/home', origin: 'https://docs.uni.example' },
    document: {
      documentElement: { hasAttribute: (n) => attrs.has(n), setAttribute: (n) => attrs.add(n) },
      addEventListener: (type, fn) => { listeners[type] = fn; },
    },
    window: {
      ...extra,
      open: (u) => opened.push(u),
      Capacitor: {
        PluginHeaders: plugins.map((name) => ({ name, methods: [] })),
        nativePromise: (plugin, method, options) => { native.push([plugin, method, options]); return Promise.resolve(); },
      },
    },
  };
  const saved = {};
  for (const [k, v] of Object.entries(stage)) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  const restore = () => {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  };
  try {
    const mod = await import(`${pathToFileURL(file).href}?${Date.now()}${Math.random()}`);
    return { mod, listeners, opened, native, attrs, restore };
  } catch (err) {
    restore();
    throw err;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function bannerStage(room, words) {
  const make = (tag) => {
    const attrs = new Set();
    return {
      tag, className: '', style: {}, children: [], attrs, on: {},
      get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); },
      getBoundingClientRect() { return { width: this.className === 'demo-banner__once' ? words : room }; },
      hasAttribute: (n) => attrs.has(n),
      removeAttribute: (n) => attrs.delete(n),
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = nodes; },
      setAttribute(n) { attrs.add(n); },
      toggleAttribute(n, on = !attrs.has(n)) { if (on) attrs.add(n); else attrs.delete(n); },
      addEventListener(type, fn) { this.on[type] = fn; },
    };
  };
  const line = make('p');
  line.append('Demo site');
  const banner = Object.assign(make('div'), { querySelector: () => line });
  return { banner, line, make };
}

async function runEarly(root, { tabs, withNav }) {
  const make = (tag) => ({
    tag, attrs: {}, children: [], textContent: '',
    get childElementCount() { return this.children.length; },
    setAttribute(n, v) { this.attrs[n] = v; },
    append(...nodes) { this.children.push(...nodes); },
  });
  const store = new Map(tabs ? [['app:bar', JSON.stringify(tabs)]] : []);
  const nav = withNav ? make('nav') : null;
  const code = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'app-early.js'), 'utf8');
  require('node:vm').runInNewContext(code, {
    document: { getElementById: () => nav, createElement: make, createElementNS: (ns, tag) => make(tag), querySelector: () => null, addEventListener: () => {} },
    sessionStorage: { getItem: (k) => store.get(k) || null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    location: { pathname: '/home' },
    matchMedia: () => ({ matches: true }),
    addEventListener: () => {},
  });
  return { nav, store };
}

async function runCache(root, { phone, plugin = true, use }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-app-cache-'));
  fs.copyFileSync(path.join(root, 'public', 'js', 'core', 'app-cache.js'), path.join(dir, 'app-cache.mjs'));
  const stage = {
    window: {
      Capacitor: {
        PluginHeaders: plugin ? [{ name: 'ScxShell', methods: [{ name: 'cacheInfo' }, { name: 'clearCache' }] }] : [{ name: 'ScxShell', methods: [{ name: 'print' }] }],
        nativePromise: async (name, method) => {
          if (phone.broken) throw new Error('broken');
          if (method === 'clearCache') phone.bytes = 0;
          return { bytes: phone.bytes, cleared: phone.cleared };
        },
      },
    },
  };
  const saved = {};
  for (const [k, v] of Object.entries(stage)) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  try {
    await use(await import(`${pathToFileURL(path.join(dir, 'app-cache.mjs')).href}?${Date.now()}${Math.random()}`));
  } finally {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function pageKeys(root) {
  const source = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  const block = /const PAGES = \{([\s\S]*?)\n\};/.exec(source);
  assert.ok(block, 'PAGES not found in server/index.js');
  return [...block[1].matchAll(/^\s*'(\/[a-z-]*)': \{/gm)].map((m) => m[1]);
}

async function appOnlyChecks({ check, call: send, signIn: signInPlain, signOut: leave, root }) {
  let person = null;
  let signedInAs = '';
  const signIn = async (identifier, password) => {
    person = { identifier, password };
    signedInAs = '';
    await signInPlain(identifier, password);
  };
  const signOut = () => {
    person = null;
    leave();
  };
  const call = async (method, url, options = {}) => {
    const agent = (options.headers || {})['User-Agent'] || '';
    if (person && agent !== signedInAs) {
      leave();
      const opened = await send('POST', '/api/auth/login', { headers: agent ? { 'User-Agent': agent } : {}, body: person });
      assert.equal(opened.status, 200, 'each device signs in by itself');
      signedInAs = agent;
    }
    return send(method, url, options);
  };
  const { isAppClient, isPublicPage, PUBLIC_PAGES } = require(path.join(root, 'server', 'lib', 'app-client.js'));
  const app = { 'User-Agent': APP_UA, Accept: HTML };
  const browser = { 'User-Agent': BROWSER_UA, Accept: HTML };
  let facultyHome = '/edu/sci/';

  await check('app: known by its User-Agent or its header, never a normal browser', async () => {
    assert.equal(isAppClient({ headers: { 'user-agent': APP_UA } }), true);
    assert.equal(isAppClient({ headers: { 'user-agent': BROWSER_UA, 'x-scholaryx-app': '1' } }), true);
    assert.equal(isAppClient({ headers: { 'user-agent': BROWSER_UA } }), false);
    assert.equal(isAppClient({ headers: { 'user-agent': BROWSER_UA, 'x-scholaryx-app': '0' } }), false);
    assert.equal(isAppClient({ headers: { 'user-agent': 'ScholaryxAppX' } }), false);
    assert.equal(isAppClient({ headers: {} }), false);
    assert.equal(isAppClient(null), false);
    for (const p of ['/', '/edu', '/edu/', '/edu/sci/', '/edu/42', '/news', '/programs', '/units', '/contact', '/qa', '/feedback', '/site', '/signup', '/apply', '/apply/me', '/apply/round/R1', '/apply/form/a1', '/apply/result/a1']) {
      assert.equal(isPublicPage(p, 'edu'), true, p);
    }
    for (const p of ['/login', '/home', '/verify', '/console', '/education', '/media/a.webp', '/api/me', '/applyx', '/admissions-office', '/api/apply/me']) assert.equal(isPublicPage(p, 'edu'), false, p);
  });

  await check('app: public pages send the app to sign-in, from the User-Agent or the header alone', async () => {
    signOut();
    const listing = await call('GET', '/programs', { headers: browser });
    const found = typeof listing.data === 'string' && /href="\/edu\/([a-z][a-z0-9-]{1,29})\/"/.exec(listing.data);
    if (found) facultyHome = `/edu/${found[1]}/`;
    for (const p of ['/', '/edu/', '/edu', facultyHome, '/news', '/programs', '/units', '/contact', '/qa', '/feedback', '/site', '/signup', '/edu/no-such-post']) {
      const r = await call('GET', p, { headers: app });
      assert.equal(r.status, 302, `${p} answered ${r.status}`);
      assert.equal(r.headers.get('location'), '/login', p);
      assert.match(r.headers.get('vary') || '', /User-Agent/);
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
    const byHeader = await call('GET', '/edu/', { headers: { ...browser, 'X-Scholaryx-App': '1' } });
    assert.equal(byHeader.headers.get('location'), '/login');
    const head = await call('HEAD', '/', { headers: app });
    assert.equal(head.headers.get('location'), '/login');
    const post = await call('POST', '/contact', { headers: { ...app, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'name=x' });
    assert.equal(post.status, 302);
    assert.equal(post.headers.get('location'), '/login');
  });

  await check('app: signed in, public pages lead to the person\'s own start page', async () => {
    await signIn('64000001', 'scholaryx-demo');
    for (const p of ['/', '/edu/', facultyHome, '/contact', '/site', '/signup']) {
      const r = await call('GET', p, { headers: app });
      assert.equal(r.headers.get('location'), '/home', p);
    }
    await signIn('teacher-001', 'scholaryx-teacher');
    assert.equal((await call('GET', '/edu/', { headers: app })).headers.get('location'), '/teacher');
    await signIn('admin', 'scholaryx-admin');
    assert.equal((await call('GET', '/', { headers: app })).headers.get('location'), '/console');
    signOut();
  });

  await check('app: internal pages, sign-in and /verify open as usual, marked as the app', async () => {
    signOut();
    for (const p of ['/login', '/verify']) {
      const r = await call('GET', p, { headers: app });
      assert.equal(r.status, 200, p);
      assert.match(r.data, /<html lang="(th|en)" data-app/, `${p} is not marked as the app`);
    }
    const login = await call('GET', '/login', { headers: app });
    assert.doesNotMatch(login.data, /<a class="auth__home"/, 'the sign-in logo must not lead to the public pages in the app');
    assert.match(login.data, /<img class="auth__logo"/);
    await signIn('64000001', 'scholaryx-demo');
    for (const p of ['/home', '/hub', '/request', '/status', '/profile', '/verify']) {
      const r = await call('GET', p, { headers: app });
      assert.equal(r.status, 200, `${p} answered ${r.status}`);
      assert.match(r.data, /data-app/, p);
    }
    const me = await call('GET', '/api/me', { headers: { 'User-Agent': APP_UA, 'X-Scholaryx-App': '1' } });
    assert.equal(me.status, 200);
    assert.equal(me.data.home, '/home');
    const profile = await call('GET', '/profile', { headers: app });
    assert.match(profile.data, /<li id="site-row" data-web-only hidden>/, 'the site editor row is web-only');
    signOut();
  });

  await check('app: error pages lead to sign-in or the start page, not the university pages', async () => {
    signOut();
    const out = await call('GET', '/no-such-page', { headers: app });
    assert.equal(out.status, 404);
    assert.doesNotMatch(out.data, /st-head|href="\/edu\//);
    assert.match(out.data, /<a class="btn btn--primary btn--lg" href="\/login">/);
    await signIn('64000001', 'scholaryx-demo');
    const signedIn = await call('GET', '/no-such-page', { headers: app });
    assert.match(signedIn.data, /<a class="btn btn--primary btn--lg" href="\/home">/);
    signOut();
  });

  await check('app: pages in the app bring the app look and a tab bar that is there from the first paint; a browser gets neither', async () => {
    await signIn('64000001', 'scholaryx-demo');
    const inside = (await call('GET', '/home', { headers: app })).data;
    assert.match(inside, /<link rel="stylesheet" href="\/css\/base\/app-look\.css\?v=[\w-]+">/);
    const early = /<script type="module" blocking="render" src="(\/js\/core\/app-early\.js\?v=[\w-]+)"><\/script>/.exec(inside);
    assert.ok(early, 'the early script has a version');
    assert.match((await call('GET', early[1], { headers: app })).headers.get('cache-control') || '', /immutable/, 'it comes from the phone, not the network');
    assert.match(fs.readFileSync(path.join(root, 'public', 'css', 'base', 'app-look.css'), 'utf8'), /body:has\(> \.app\)::before \{[^}]*position: fixed;[^}]*height: env\(safe-area-inset-top\);[^}]*animation-timeline: scroll\(root\);/, 'once scrolled, the clock of the phone has its own ground');
    assert.match(fs.readFileSync(path.join(root, 'public', 'css', 'base', 'app-look.css'), 'utf8'), /body\.auth-page::before \{[^}]*height: env\(safe-area-inset-top\);[^}]*background: var\(--c-navy\);/, 'on the sign-in page too');
    assert.match(fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'auth.css'), 'utf8'), /\.auth__form \+ \.auth__switch \{ margin-top: \.875rem; \}/, 'the button to change the server keeps its distance from the form');
    assert.match(inside, /<a class="avatar" id="avatar" href="\/profile"/);
    assert.doesNotMatch((await call('GET', '/home', { headers: browser })).data, /app-look|app-early/);
    signOut();
  });

  await check('app: scripts, icons and colours of a page come from the phone without asking the server again; a browser keeps its addresses', async () => {
    const cacheOf = async (p) => (await call('GET', p, { headers: app })).headers.get('cache-control') || '';
    await signIn('64000001', 'scholaryx-demo');
    const inside = (await call('GET', '/profile', { headers: app })).data;
    const loader = /<script type="module" src="(\/js\/~([\w-]{16})\/core\/lazy\.js\?page=profile&amp;v=[\w-]+)"/.exec(inside);
    assert.ok(loader, 'the loader sits under the version of all scripts');
    assert.match(await cacheOf(loader[1].replace('&amp;', '&')), /immutable/);
    assert.match(await cacheOf(`/js/~${loader[2]}/pages/profile.js`), /immutable/);
    assert.equal(await cacheOf(`/js/~${'x'.repeat(16)}/pages/profile.js`), 'no-cache', 'the version of another release is not kept');
    assert.equal(await cacheOf('/js/pages/profile.js'), 'no-cache');
    assert.equal((await call('GET', `/js/~${loader[2]}/pages/no-such.js`, { headers: app })).status, 404);
    const icons = /<use href="(\/assets\/icons\.svg\?v=[\w-]+)#/.exec(inside)[1];
    const brand = /href="(\/brand\.css\?v=[\w-]+)"/.exec(inside)[1];
    for (const p of [icons, brand]) assert.match(await cacheOf(p), /immutable/, p);
    assert.doesNotMatch(inside, /"\/assets\/icons\.svg#/);
    const outside = (await call('GET', '/profile', { headers: browser })).data;
    assert.doesNotMatch(outside, /\/js\/~|data-files|icons\.svg\?v=|brand\.css\?v=/);
    signOut();
  });

  await check('app: the first pages are in the language of the phone until the person picks one; a browser keeps the language of the site', async () => {
    signOut();
    const langOf = async (headers, p = '/login') => /<html lang="([a-z]{2})"/.exec((await call('GET', p, { headers })).data)[1];
    const other = (await langOf(browser)) === 'th' ? 'en' : 'th';
    const phone = { 'Accept-Language': `${other}-XX,${other};q=0.9,fr;q=0.8` };
    assert.equal(await langOf({ ...app, ...phone }), other);
    assert.equal(await langOf({ ...app, ...phone }, '/no-such-page'), other);
    assert.notEqual(await langOf({ ...browser, ...phone }), other);
    assert.notEqual(await langOf({ ...app, 'Accept-Language': 'fr-FR,fr;q=0.9' }), other, 'a language the site does not have');
    const { choose } = require(path.join(root, 'server', 'lib', 'languages.js'));
    const pick = (x, on = ['en', 'th']) => choose(x, { languages: { enabled: on, default: 'en' } }).lang;
    assert.deepEqual([pick({ device: 'th' }), pick({ device: 'th', cookie: 'en' }), pick({ device: 'th', user: { lang: 'en' } }), pick({ device: 'th' }, ['en']), pick({ device: 'en;q=0.1, th;q=0.9' }), pick({ device: 'th;q=0' })], ['th', 'en', 'en', 'en', 'th', 'en']);
  });

  await check('app: the phone keeps the files of the pages that are opened, and nothing is downloaded ahead', async () => {
    await signIn('64000001', 'scholaryx-demo');
    const page = (await call('GET', '/hub', { headers: app })).data;
    const wanted = [...page.matchAll(/<(?:link rel="stylesheet" href|script type="module" src|script type="module" blocking="render" src)="([^"]+)"/g)].map((m) => m[1].replace('&amp;', '&'));
    assert.ok(wanted.length > 10);
    for (const f of wanted.filter((x) => !x.includes('demo-banner'))) assert.match((await call('GET', f, { headers: app })).headers.get('cache-control') || '', /immutable/, f);
    assert.doesNotMatch(page, /data-files/);
    assert.equal((await call('GET', '/app-files.json', { headers: { ...app, Accept: 'application/json' } })).status, 404);
    signOut();
    const read = (name) => fs.readFileSync(path.join(root, 'public', 'js', 'core', name), 'utf8');
    for (const name of ['app-files.js', 'app-cache.js', 'app-shell.js', 'app-early.js']) assert.doesNotMatch(read(name), /app-files\.json|keepFiles|priority: 'low'/, name);
    assert.match(fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'profile.js'), 'utf8'), /if \(inApp\) \{\n {4}import\('\.\.\/core\/app-cache\.js'\)/, 'a browser does not load the part of the app');
  });

  await check('app: a script that changes after the version was made is not kept under the old version', async () => {
    const { createAppFiles } = require(path.join(root, 'server', 'lib', 'app-files.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-app-files-'));
    try {
      fs.mkdirSync(path.join(dir, 'js', 'core'), { recursive: true });
      const file = path.join(dir, 'js', 'core', 'a.js');
      fs.writeFileSync(file, 'one');
      let time = Date.now() + 5000;
      const files = createAppFiles({ publicDir: dir, now: () => time });
      const old = files.versions().js;
      const cache = (v) => files.script(`/js/~${v}/core/a.js`).headers['Cache-Control'];
      assert.match(cache(old), /immutable/);
      fs.writeFileSync(file, 'two!');
      const later = new Date(time + 500);
      fs.utimesSync(file, later, later);
      time += 1000;
      assert.equal(cache(old), 'no-cache', 'changed a moment ago');
      time += 5000;
      assert.notEqual(files.versions().js, old);
      assert.equal(cache(old), 'no-cache');
      assert.match(cache(files.versions().js), /immutable/);
      for (const p of ['/js/~short/core/a.js', `/js/~${old}/../../server/index.js`, `/js/~${old}/core/none.js`, '/js/core/a.js']) assert.equal(files.script(p), null, p);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('app: the account page clears the saved files only where the app can, shows their size, and says so', async () => {
    const said = [];
    const make = () => ({ hidden: true, textContent: '', attrs: {}, addEventListener(type, fn) { this.click = fn; }, getAttribute(n) { return this.attrs[n]; }, setAttribute(n, v) { this.attrs[n] = v; }, removeAttribute(n) { delete this.attrs[n]; } });
    const parts = () => ({ row: make(), button: make(), size: make(), sizeText: (n) => `${n} B`, onCleared: () => said.push('ok'), onFailed: () => said.push('failed') });
    const phone = { cleared: '0', bytes: 1234 };
    const inside = parts();
    await runCache(root, { phone, use: async (m) => {
      await m.offerCacheClear(inside);
      assert.deepEqual([inside.row.hidden, inside.size.textContent], [false, '1234 B']);
      await inside.button.click();
      assert.equal(inside.size.textContent, '0 B');
      phone.broken = true;
      await inside.button.click();
    } });
    assert.deepEqual(said, ['ok', 'failed']);
    const old = parts();
    await runCache(root, { phone, plugin: false, use: (m) => m.offerCacheClear(old) });
    assert.equal(old.row.hidden, true);
    assert.match(fs.readFileSync(path.join(root, 'views', 'profile.html'), 'utf8'), /<li id="app-cache-row" hidden>/);
    assert.match(fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'profile.css'), 'utf8'), /^\.panel__link \{[^}]*width: 100%;/m, 'a row that is a button is as wide as a row that is a link');
  });

  await check('app: where a photo can be attached the Android app offers the camera, keeps the files chosen before, and leaves other file boxes alone', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-app-photo-'));
    const make = (tag, props = {}, ...children) => {
      const on = {};
      return { tag, props, children: children.flat(Infinity), on, addEventListener: (type, fn) => { on[type] = fn; }, append() {}, remove() { this.gone = true; }, showModal() { this.open = true; }, close() { this.open = false; if (on.close) on.close(); } };
    };
    const inputOf = (accept, { capture = false, multiple = false, files = [] } = {}) => {
      const attrs = new Set(capture ? ['capture'] : []);
      const on = {};
      const el = {
        accept, multiple, files, disabled: false, opened: [], on,
        matches: (s) => s === 'input[type="file"]', hasAttribute: (n) => attrs.has(n), setAttribute: (n) => attrs.add(n), removeAttribute: (n) => attrs.delete(n),
        addEventListener: (type, fn) => { on[type] = fn; }, removeEventListener: (type) => { delete on[type]; },
        click() { let stopped = false; heard.click({ target: el, preventDefault: () => { stopped = true; } }); if (!stopped) el.opened.push([el.accept, attrs.has('capture')]); return stopped; },
      };
      return el;
    };
    const heard = {};
    const shown = [];
    class Transfer { constructor() { this.files = []; this.items = { add: (f) => this.files.push(f) }; } }
    const stage = {
      document: { querySelector: () => ({}), head: { append() {} }, body: { append: (el) => shown.push(el) }, addEventListener: (type, fn) => { heard[type] = fn; } },
      DataTransfer: Transfer,
      window: {},
    };
    const saved = Object.fromEntries(Object.keys(stage).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    for (const [k, v] of Object.entries(stage)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    globalThis.__make = make;
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
      fs.writeFileSync(path.join(dir, 'dom.js'), 'export const h = (...a) => globalThis.__make(...a);\nexport const icon = () => null;\n');
      fs.writeFileSync(path.join(dir, 'i18n.js'), 'export const t = (key) => key;\n');
      fs.copyFileSync(path.join(root, 'public', 'js', 'core', 'app-photo.js'), path.join(dir, 'app-photo.js'));
      const { setUpPhotos } = await import(pathToFileURL(path.join(dir, 'app-photo.js')).href);
      const phone = (methods, yes) => { stage.window.Capacitor = { PluginHeaders: [{ name: 'ScxShell', methods: methods.map((name) => ({ name })) }], nativePromise: async () => ({ yes }) }; };
      await setUpPhotos();
      phone(['print'], true);
      await setUpPhotos();
      phone(['canTakePhotos'], false);
      await setUpPhotos();
      assert.equal(heard.click, undefined, 'a browser, an older app and a phone without a camera keep the file window');
      phone(['canTakePhotos'], true);
      await setUpPhotos();
      const later = () => new Promise((r) => setTimeout(r, 5));
      const pdf = inputOf('.pdf,application/pdf');
      assert.equal(pdf.click(), false);
      assert.deepEqual(pdf.opened, [['.pdf,application/pdf', false]]);
      const box = inputOf('application/pdf,image/jpeg', { multiple: true, files: ['first'] });
      assert.equal(box.click(), true);
      await later();
      const buttons = (dialog) => dialog.children[0].children.filter((x) => x.tag === 'button');
      const [camera] = buttons(shown.at(-1));
      camera.props.onclick();
      assert.equal(shown.at(-1).gone, true);
      assert.deepEqual(box.opened, [['image/*', true]], 'the app opens its camera only for exactly image/*');
      await later();
      assert.deepEqual([box.accept, box.hasAttribute('capture')], ['application/pdf,image/jpeg', false]);
      box.files = ['photo'];
      box.on.change();
      assert.deepEqual(box.files, ['first', 'photo']);
      box.click();
      await later();
      buttons(shown.at(-1))[1].props.onclick();
      assert.deepEqual(box.opened[1], ['application/pdf,image/jpeg', false]);
      const own = inputOf('image/jpeg,image/png', { capture: true });
      assert.equal(own.click(), false);
      assert.deepEqual(own.opened, [['image/*', true]], 'a button that already asks for the camera gets it');
    } finally {
      delete globalThis.__make;
      for (const [k, d] of Object.entries(saved)) {
        if (d) Object.defineProperty(globalThis, k, d);
        else delete globalThis[k];
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const manifest = path.join(root, '..', 'app', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
    if (fs.existsSync(manifest)) assert.match(fs.readFileSync(manifest, 'utf8'), /<queries>\s*<intent>\s*<action android:name="android\.media\.action\.IMAGE_CAPTURE" \/>/, 'Android hides the camera from an app that does not name it');
  });

  await check('app: a Scholaryx server says what it is, so the app opens no other address; Google sign-in, which Google refuses inside an app, is not offered in it', async () => {
    signOut();
    const sign = await call('GET', '/.well-known/scholaryx.json', { headers: { 'User-Agent': APP_UA, Accept: 'application/json' } });
    assert.equal(sign.status, 200);
    assert.equal(sign.data.product, 'Scholaryx');
    const { ssoOpensInApp } = require(path.join(root, 'server', 'lib', 'app-client.js'));
    const using = (auth) => ssoOpensInApp({ get: () => ({ auth }) });
    assert.deepEqual([using({ sso: { provider: 'google' } }), using({ sso: { provider: 'microsoft' } }), using({ sso: { provider: 'oidc' } }), using(undefined)], [false, true, true, true]);
    assert.match(fs.readFileSync(path.join(root, 'server', 'api', 'home.js'), 'utf8'), /\(!isAppClient\(req\) \|\| ssoOpensInApp\(settings\)\) && await isSsoUsable/);
  });

  await check('home screen: a phone can keep the website as an app, with an icon that iPhones accept', async () => {
    signOut();
    const page = (await call('GET', '/login', { headers: browser })).data;
    const icon = /<link rel="apple-touch-icon" href="([^"]+)">/.exec(page);
    assert.ok(icon);
    assert.match(page, /<meta name="apple-mobile-web-app-capable" content="yes">/);
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public', 'manifest.webmanifest'), 'utf8'));
    const sizeOf = (file) => { const b = fs.readFileSync(path.join(root, 'public', file)); return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`; };
    assert.equal(sizeOf(icon[1]), '180x180');
    const pngs = manifest.icons.filter((i) => i.type === 'image/png');
    assert.deepEqual(pngs.map((i) => i.sizes), ['192x192', '512x512', '512x512']);
    for (const i of pngs) assert.equal(sizeOf(i.src), i.sizes, i.src);
    assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'));
  });

  await check('app: the tab bar of the last page is drawn at once, only with links of this site, and is forgotten on the sign-in page', async () => {
    const tabs = [
      { href: '/home', icon: '/assets/icons.svg#home', label: '<b>Home</b>' },
      { href: '//evil.example', icon: '/assets/icons.svg#home', label: 'x' },
      { href: 'javascript:alert(1)', icon: '/assets/icons.svg#home', label: 'x' },
      { href: '/hub', icon: 'https://evil.example/i.svg#a', label: 'x' },
      { href: '', icon: '/assets/icons.svg#menu', label: 'More' },
    ];
    const inApp = await runEarly(root, { tabs, withNav: true });
    const items = inApp.nav.children[0].children.map((li) => li.children[0]);
    assert.deepEqual(items.map((x) => [x.tag, x.attrs.href, x.attrs['aria-current'], x.children[1].textContent]), [['a', '/home', 'page', '<b>Home</b>'], ['button', undefined, undefined, 'More']]);
    assert.equal((await runEarly(root, { tabs: null, withNav: true })).nav.children.length, 0);
    assert.equal((await runEarly(root, { tabs, withNav: false })).store.size, 0);
  });

  await check('app: the demo notice is one line that runs round when it does not fit, goes on from page to page, and a tap opens it whole', async () => {
    const code = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'app-early.js'), 'utf8');
    const runAt = (now, room, words) => {
      const s = bannerStage(room, words);
      require('node:vm').runInNewContext(code, {
        document: { getElementById: () => null, createElement: s.make, querySelector: () => s.banner, addEventListener: () => {} },
        sessionStorage: { removeItem: () => {} }, addEventListener: () => {}, Date: { now: () => now },
      });
      return { ...s, track: s.line.children[0].children[0] };
    };
    const long = runAt(24000 * 5 + 6000, 300, 900);
    assert.ok(long.banner.attrs.has('data-run'));
    assert.equal(long.track.children.length, 2);
    assert.deepEqual(long.track.children.map((x) => [x.textContent, x.attrs.has('aria-hidden')]), [['Demo site', false], ['Demo site', true]], 'a screen reader hears it once');
    assert.deepEqual([long.track.style.animationDuration, long.track.style.animationDelay], ['24000ms', '-6000ms']);
    long.banner.on.click();
    assert.ok(long.banner.attrs.has('data-open'));
    long.banner.on.click();
    assert.ok(!long.banner.attrs.has('data-open'));
    assert.ok(!runAt(0, 900, 300).banner.attrs.has('data-run'), 'words that fit stand still');
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'base', 'app-look.css'), 'utf8');
    assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\s*html\[data-app\] \.demo-banner\[data-run\]/, 'it stands still for people who asked for less motion');
  });

  await check('app: a normal browser sees the public pages as before', async () => {
    signOut();
    const edu = await call('GET', '/edu/', { headers: browser });
    assert.equal(edu.status, 200);
    assert.match(edu.headers.get('vary') || '', /Cookie/);
    assert.notEqual((await call('GET', '/', { headers: browser })).headers.get('location'), '/login');
    assert.notEqual((await call('GET', facultyHome, { headers: browser })).headers.get('location'), '/login');
    const login = await call('GET', '/login', { headers: browser });
    assert.doesNotMatch(login.data, /data-app/);
    assert.match(login.data, /<a class="auth__home" href="\/edu\/"/);
    const missing = await call('GET', '/no-such-page', { headers: browser });
    assert.match(missing.data, /<header class="st-head">/);
    await signIn('64000001', 'scholaryx-demo');
    assert.doesNotMatch((await call('GET', '/home', { headers: browser })).data, /data-app/);
    signOut();
  });

  await check('app: in the app, menus skip public pages and their links open in the phone\'s browser', async () => {
    const inside = await loadShell(root, { userAgent: APP_UA });
    const m = inside.mod;
    try {
      assert.equal(m.inApp, true);
      assert.deepEqual(m.appHeaders(), { 'X-Scholaryx-App': '1' });
      for (const href of ['/home', '/staff#news', '#users', '/api/files/x', '/templates/sections.csv', 'mailto:a@b.example', 'tel:021234567']) assert.equal(m.opensInApp(href), true, href);
      for (const href of ['/', '/edu/', '/edu/sci/', '/news', '/contact', '/site', '/signup', 'https://other.example/', 'https://login.microsoftonline.com/x']) assert.equal(m.opensInApp(href), false, href);
      m.setUpApp();
      assert.ok(inside.attrs.has('data-app'));
      const click = (href, extra = {}) => {
        let prevented = false;
        const link = { href: new URL(href, 'https://docs.uni.example/home').href, hasAttribute: (n) => n in extra };
        inside.listeners.click({ defaultPrevented: false, button: 0, target: { closest: () => link }, preventDefault: () => { prevented = true; } });
        return prevented;
      };
      assert.equal(click('/edu/'), true);
      assert.deepEqual(inside.native.at(-1), ['AppLauncher', 'openUrl', { url: 'https://docs.uni.example/edu/' }]);
      assert.equal(click('https://other.example/a'), true);
      assert.equal(click('/status'), false);
      assert.equal(click('/edu/a.pdf', { download: '' }), false);
      assert.equal(inside.native.length, 2);
    } finally {
      inside.restore();
    }

    const marked = await loadShell(root, { userAgent: BROWSER_UA, marked: true });
    marked.restore();
    assert.equal(marked.mod.inApp, true, 'a page the server marked as the app counts as the app');

    const outside = await loadShell(root, { userAgent: BROWSER_UA });
    try {
      assert.equal(outside.mod.inApp, false);
      assert.deepEqual(outside.mod.appHeaders(), {});
      outside.mod.setUpApp();
    } finally {
      outside.restore();
    }
    assert.equal(outside.listeners.click, undefined, 'a normal browser keeps its links as they are');

    const expected = pageKeys(root).filter((p) => !PUBLIC_PAGES.has(p)).sort();
    assert.deepEqual([...m.APP_PAGES].sort(), expected, 'APP_PAGES in public/js/core/app-shell.js must list the internal pages of server/index.js');

    const js = (f) => fs.readFileSync(path.join(root, 'public', 'js', f), 'utf8');
    assert.equal((js('core/api.js').match(/\.\.\.appHeaders\(\)/g) || []).length, 2, 'both API calls send the app header');
    assert.match(js('pages/admin-timetable.js'), /\.\.\.appHeaders\(\)/);
    assert.match(js('core/menus.js'), /inApp && item\.href && !item\.action && !opensInApp\(item\.href\)/);
    assert.match(js('core/nav.js'), /menuOf\(me, \{ featureOn, inApp, opensInApp, extra \}\)/);
    assert.match(js('core/boot.js'), /setUpApp\(\);/);
    assert.match(fs.readFileSync(path.join(root, 'public', 'css', 'base', 'reset.css'), 'utf8'), /html\[data-app\] \[data-web-only\] \{ display: none !important; \}/);
  });

  const appDir = path.resolve(root, '..', 'app');
  if (!fs.existsSync(path.join(appDir, 'capacitor.config.json'))) return;

  await check('app: starts at /login, names itself to the server, and a release needs https', async () => {
    const config = JSON.parse(fs.readFileSync(path.join(appDir, 'capacitor.config.json'), 'utf8'));
    assert.equal(config.server.appStartPath, '/login');
    assert.ok(fs.existsSync(path.join(appDir, 'www', 'login', 'index.html')), 'iOS needs www/login to exist to start at /login');
    assert.equal(isAppClient({ headers: { 'user-agent': `${BROWSER_UA} ${config.appendUserAgent}` } }), true, 'appendUserAgent is not what the server looks for');
    const { releaseProblems } = require(path.join(appDir, 'scripts', 'release-check.js'));
    const good = { ...config, server: { ...config.server, url: 'https://docs.uni.example', cleartext: false } };
    assert.deepEqual(releaseProblems(good), []);
    assert.ok(releaseProblems({ ...good, server: { ...good.server, url: 'http://docs.uni.example' } }).some((p) => /https/.test(p)));
    assert.ok(releaseProblems({ ...good, server: { ...good.server, url: 'http://10.0.2.2:3000' } }).length);
    assert.ok(releaseProblems({ ...good, server: { ...good.server, cleartext: true } }).some((p) => /cleartext/.test(p)));
    const noFlag = { ...good.server };
    delete noFlag.cleartext;
    assert.ok(releaseProblems({ ...good, server: noFlag }).some((p) => /cleartext/.test(p)), 'cleartext must be turned off in so many words');
    assert.ok(releaseProblems({ ...good, server: { ...good.server, allowNavigation: ['*'] } }).length);
    assert.ok(releaseProblems({ ...good, server: { ...good.server, url: 'https://docs.uni.example/login' } }).length);
    assert.ok(releaseProblems({ ...good, appendUserAgent: '' }).length);
    const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
    assert.match(pkg.scripts.release, /^node scripts\/release-check\.js && /);
  });

  await check('app: the release check passes for a ready app in any year and in a fork, whatever years or names its license files carry', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-release-'));
    try {
      fs.cpSync(path.join(appDir, 'scripts'), path.join(tmp, 'app', 'scripts'), { recursive: true });
      const config = JSON.parse(fs.readFileSync(path.join(appDir, 'capacitor.config.json'), 'utf8'));
      const ready = { ...config, server: { ...config.server, url: 'https://docs.uni.example', cleartext: false } };
      const configFile = path.join(tmp, 'app', 'capacitor.config.json');
      fs.writeFileSync(configFile, JSON.stringify(ready));
      fs.writeFileSync(path.join(tmp, 'LICENSE'), 'MIT License\n\nCopyright (c) 2019 A University Fork\n');
      const run = () => spawnSync(process.execPath, [path.join(tmp, 'app', 'scripts', 'release-check.js')], { encoding: 'utf8', windowsHide: true });
      const passed = run();
      assert.equal(passed.status, 0, passed.stdout + passed.stderr);
      fs.writeFileSync(configFile, JSON.stringify(config));
      assert.equal(run().status, 1, 'an app that still points at the try-out address is refused');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('app: package-lock.json is committed and matches package.json', async () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.join(appDir, 'package-lock.json'), 'utf8'));
    for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
      const entry = lock.packages[`node_modules/${name}`];
      assert.ok(entry, `${name} is missing from package-lock.json: run npm install --package-lock-only in app/`);
      assert.equal(entry.version, version, name);
    }
  });
}

module.exports = { appOnlyChecks, loadShell, APP_UA, BROWSER_UA };
