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

async function loadShell(root, { userAgent, marked = false }) {
  const source = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'app-shell.js'), 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-app-shell-'));
  const file = path.join(dir, 'app-shell.mjs');
  fs.writeFileSync(file, source);
  const listeners = {};
  const opened = [];
  const native = [];
  const attrs = new Set(marked ? ['data-app'] : []);
  const stage = {
    navigator: { userAgent },
    location: { href: 'https://docs.uni.example/home', origin: 'https://docs.uni.example' },
    document: {
      documentElement: { hasAttribute: (n) => attrs.has(n), setAttribute: (n) => attrs.add(n) },
      addEventListener: (type, fn) => { listeners[type] = fn; },
    },
    window: {
      open: (u) => opened.push(u),
      Capacitor: {
        PluginHeaders: [{ name: 'AppLauncher', methods: [] }],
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

function pageKeys(root) {
  const source = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  const block = /const PAGES = \{([\s\S]*?)\n\};/.exec(source);
  assert.ok(block, 'PAGES not found in server/index.js');
  return [...block[1].matchAll(/^\s*'(\/[a-z-]*)': \{/gm)].map((m) => m[1]);
}

async function appOnlyChecks({ check, call, signIn, signOut, root }) {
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

module.exports = { appOnlyChecks };
