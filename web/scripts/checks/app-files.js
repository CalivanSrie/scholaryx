// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { loadShell, APP_UA } = require('./app-only');

const SITE = 'https://docs.uni.example';

class Reader {
  readAsDataURL(blob) {
    blob.arrayBuffer().then((b) => {
      this.result = `data:${blob.type};base64,${Buffer.from(b).toString('base64')}`;
      this.onload();
    });
  }
}

const STUBS = {
  'app-shell.js': "export const appHeaders = () => ({ 'X-Scholaryx-App': '1' });\n",
  'api.js': 'export class ApiError extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }\n',
  'errors.js': 'export const errorText = (err) => `error:${err.code}`;\n',
  'i18n.js': 'export const t = (key) => key;\n',
  'toast.js': 'export const toast = (text, options = {}) => { globalThis.__toasts.push([text, options.tone || "info"]); };\n',
  '../components/confirm.js': 'export const confirmBox = async (text, options) => { globalThis.__questions.push([text, options]); return globalThis.__agrees; };\n',
};

async function openPage(root, { plugins, answer = () => ({}), respond, ink = () => null, agrees = true, fading = () => false, inset = () => 24 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-app-files-'));
  const native = [];
  const asked = [];
  const events = [];
  const attrs = new Set();
  const listeners = {};
  const stage = {
    __toasts: [],
    __questions: [],
    __agrees: agrees,
    FileReader: Reader,
    location: { href: `${SITE}/home`, origin: SITE },
    document: {
      title: 'Timetable',
      documentElement: { setAttribute: (n) => attrs.add(n), matches: (selector) => selector === ':active-view-transition' && fading(), append() {} },
      createElement: () => ({
        style: {},
        remove() {},
        getBoundingClientRect() { return { height: inset(/safe-area-inset-(\w+)/.exec(this.style.cssText)[1]) }; },
      }),
      addEventListener: (type, fn) => { listeners[type] = fn; },
      elementFromPoint: (x, y) => ink(y),
    },
    CSS: { supports: (condition) => condition === 'selector(:active-view-transition)' },
    innerWidth: 400,
    innerHeight: 800,
    getComputedStyle: (color) => ({ color }),
    requestAnimationFrame: (fn) => fn(),
    window: {
      addEventListener: (type, fn, first) => { listeners[`window:${type}`] = { fn, first }; },
      dispatchEvent: (e) => events.push(e.type),
      Capacitor: {
        PluginHeaders: plugins.map((p) => (typeof p === 'string' ? { name: p, methods: [] } : p)),
        nativePromise: async (plugin, method, options) => {
          native.push([plugin, method, options]);
          return answer(plugin, method, options);
        },
      },
    },
    fetch: async (url, options) => {
      asked.push([url, options]);
      return respond(url);
    },
  };
  const saved = {};
  for (const [k, v] of Object.entries(stage)) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  const { createObjectURL, revokeObjectURL } = URL;
  const close = () => {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    for (const folder of ['core', 'components']) fs.mkdirSync(path.join(dir, folder));
    for (const [name, text] of Object.entries(STUBS)) fs.writeFileSync(path.join(dir, 'core', name), text);
    fs.copyFileSync(path.join(root, 'public', 'js', 'core', 'app-files.js'), path.join(dir, 'core', 'app-files.js'));
    const mod = await import(pathToFileURL(path.join(dir, 'core', 'app-files.js')).href);
    mod.setUpAppFiles();
    const click = async (href, download) => {
      let prevented = false;
      const held = new Map();
      const link = {
        href: new URL(href, `${SITE}/home`).href,
        download: download || '',
        hasAttribute: (n) => n === 'download' && download !== undefined,
        getAttribute: (n) => held.get(n) || null,
        setAttribute: (n, v) => held.set(n, v),
        removeAttribute: (n) => held.delete(n),
      };
      if (listeners.click) listeners.click({ defaultPrevented: false, button: 0, target: { closest: () => link }, preventDefault: () => { prevented = true; } });
      for (let i = 0; prevented && held.has('aria-busy') && i < 400; i++) await new Promise((r) => setTimeout(r, 5));
      assert.ok(!held.has('aria-busy'), 'the link stays busy');
      return prevented;
    };
    return { mod, click, close, listeners, native, asked, events, attrs, toasts: stage.__toasts, questions: stage.__questions, window: stage.window };
  } catch (err) {
    close();
    throw err;
  }
}

const pdf = () => new Response('%PDF-1', { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': "attachment; filename=\"_.pdf\"; filename*=UTF-8''%E0%B9%83%E0%B8%9A%2Fa.pdf" } });

async function appFilesChecks({ check, root }) {
  await check('app files: on Android a document of the server and a file made by the page are saved where the person chooses', async () => {
    const page = await openPage(root, { plugins: ['ScxShell'], answer: () => ({ saved: true }), respond: pdf });
    try {
      assert.equal(await page.click('/api/competency/me/1/report.pdf'), true, 'a link to a file without "download" is caught too');
      assert.deepEqual(page.asked.map(([url, o]) => [url, o.credentials, o.headers]), [[`${SITE}/api/competency/me/1/report.pdf`, 'same-origin', { 'X-Scholaryx-App': '1' }]]);
      assert.deepEqual(page.native.at(-1), ['ScxShell', 'saveFile', { name: 'ใบ_a.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1').toString('base64') }]);
      const url = URL.createObjectURL(new Blob(['one\ntwo'], { type: 'text/plain' }));
      assert.equal(await page.click(url, 'codes.txt'), true);
      assert.deepEqual(page.native.at(-1), ['ScxShell', 'saveFile', { name: 'codes.txt', type: 'text/plain', data: Buffer.from('one\ntwo').toString('base64') }]);
      assert.deepEqual(page.toasts, [['common.fileSaved', 'info'], ['common.fileSaved', 'info']]);
      URL.revokeObjectURL(url);
      assert.equal(await page.click(url, 'codes.txt'), false, 'a file the page let go is not kept');
    } finally {
      page.close();
    }
  });

  await check('app files: a calendar file goes to the calendar app of the phone, and to the "Save as" window when there is none or the app is older', async () => {
    const shell = { name: 'ScxShell', methods: [{ name: 'openCalendar' }] };
    for (const [plugin, opened, methods] of [[shell, true, ['openCalendar']], [shell, false, ['openCalendar', 'saveFile']], ['ScxShell', true, ['saveFile']]]) {
      const page = await openPage(root, { plugins: [plugin], answer: (_, method) => (method === 'openCalendar' ? { opened } : { saved: true }), respond: pdf });
      try {
        const data = Buffer.from('BEGIN:VCALENDAR').toString('base64');
        assert.equal(await page.click(URL.createObjectURL(new Blob(['BEGIN:VCALENDAR'], { type: 'text/calendar; charset=utf-8' })), 'scholaryx.ics'), true);
        assert.deepEqual(page.native.map(([, m]) => m), methods);
        if (methods[0] === 'openCalendar') assert.deepEqual(page.native[0][2], { data });
        else assert.deepEqual(page.native[0][2], { name: 'scholaryx.ics', type: 'text/calendar', data });
      } finally {
        page.close();
      }
    }
  });

  await check('app files: a phone without a calendar app is told so before anything is saved, and nothing is saved when the person says no', async () => {
    const shell = { name: 'ScxShell', methods: [{ name: 'openCalendar' }] };
    for (const [opened, agrees, methods] of [[false, true, ['openCalendar', 'saveFile']], [false, false, ['openCalendar']], [true, true, ['openCalendar']]]) {
      const page = await openPage(root, { plugins: [shell], agrees, answer: (_, method) => (method === 'openCalendar' ? { opened } : { saved: true }), respond: pdf });
      try {
        await page.click(URL.createObjectURL(new Blob(['BEGIN:VCALENDAR'], { type: 'text/calendar' })), 'scholaryx.ics');
        assert.deepEqual(page.questions, opened ? [] : [['calendar.file.none', { title: 'calendar.file.noneTitle', confirmLabel: 'calendar.file.save' }]]);
        assert.deepEqual(page.native.map(([, m]) => m), methods);
        assert.deepEqual(page.toasts, methods.includes('saveFile') ? [['common.fileSaved', 'info']] : []);
      } finally {
        page.close();
      }
    }
    for (const lang of ['th', 'en']) {
      const words = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
      for (const key of ['none', 'noneTitle', 'save']) assert.ok(words[`calendar.file.${key}`], `${lang} ${key}`);
    }
  });

  await check('app files: sign-in links, pages and other sites are left alone, and closing the save window says nothing', async () => {
    const page = await openPage(root, { plugins: ['ScxShell'], answer: () => ({ saved: false }), respond: pdf });
    try {
      for (const href of ['/api/auth/sso', '/status', 'https://other.example/a.pdf']) assert.equal(await page.click(href), false, href);
      assert.equal(await page.click('https://other.example/a.pdf', 'a.pdf'), false);
      assert.equal(page.asked.length, 0);
      assert.equal(await page.click('/api/files/1', ''), true);
      assert.deepEqual(page.toasts, []);
    } finally {
      page.close();
    }
  });

  await check('app files: a refused or failed download says why and saves nothing', async () => {
    let respond = () => new Response('{"error":"not_found"}', { status: 404 });
    const page = await openPage(root, { plugins: ['ScxShell'], respond: (url) => respond(url) });
    try {
      await page.click('/api/files/1', '');
      respond = () => { throw new TypeError('network'); };
      await page.click('/api/files/1', '');
      assert.deepEqual(page.toasts, [['error:not_found', 'error'], ['error:offline', 'error']]);
      assert.equal(page.native.length, 0);
    } finally {
      page.close();
    }
  });

  await check('app files: on iPhone the file goes to the share window and the copy is removed, also when the window is closed', async () => {
    const page = await openPage(root, {
      plugins: ['Filesystem', 'Share'],
      respond: pdf,
      answer: (plugin, method) => {
        if (method === 'share') throw new Error('Share canceled');
        return { uri: 'file:///cache/scx-files/a.pdf' };
      },
    });
    try {
      assert.equal(await page.click('/api/files/1', ''), true);
      assert.deepEqual(page.native.map(([p, m]) => `${p}.${m}`), ['Filesystem.writeFile', 'Share.share', 'Filesystem.deleteFile']);
      assert.deepEqual(page.native[1][2], { files: ['file:///cache/scx-files/a.pdf'] });
      assert.equal(page.native[0][2].path, page.native[2][2].path);
      assert.deepEqual(page.toasts, []);
      assert.ok(page.attrs.has('data-no-print'), 'print buttons that would do nothing are hidden');
    } finally {
      page.close();
    }
  });

  await check('app files: an app from before these plugins keeps its links, and hides the print buttons', async () => {
    const page = await openPage(root, { plugins: ['AppLauncher'], respond: pdf });
    try {
      assert.equal(await page.click('/api/files/1', ''), false);
      assert.ok(page.attrs.has('data-no-print'));
      assert.match(fs.readFileSync(path.join(root, 'public', 'css', 'base', 'reset.css'), 'utf8'), /html\[data-no-print\] \[data-print\] \{ display: none !important; \}/);
    } finally {
      page.close();
    }
  });

  await check('app files: printing in the app tells the page before and after, and no page tidies up before the print window is done', async () => {
    let finish;
    const page = await openPage(root, { plugins: ['ScxShell'], respond: pdf, answer: () => new Promise((r) => { finish = r; }) });
    try {
      page.window.print();
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(page.events, ['beforeprint']);
      assert.deepEqual(page.native.at(-1), ['ScxShell', 'print', { title: 'Timetable' }]);
      finish();
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(page.events, ['beforeprint', 'afterprint']);
      for (const type of ['beforeprint', 'afterprint']) {
        const { fn, first } = page.listeners[`window:${type}`];
        let stopped = 0;
        for (const isTrusted of [true, false]) fn({ isTrusted, stopImmediatePropagation: () => { stopped += 1; } });
        assert.deepEqual([first, stopped], [true, 1], `the web view sends ${type} for every preview it draws; only the end of the print window counts`);
      }
      assert.ok(!page.attrs.has('data-no-print'));
    } finally {
      page.close();
    }
    const folder = path.join(root, 'public', 'js');
    for (const name of fs.readdirSync(folder, { recursive: true }).filter((n) => n.endsWith('.js'))) {
      assert.doesNotMatch(fs.readFileSync(path.join(folder, name), 'utf8'), /window\.print\(\);\s*[\w.]+\.classList\.remove/, `${name} tidies up right after window.print()`);
    }
  });

  await check('app: the clock and battery of the phone stay readable on dark and light page heads, also after scrolling', async () => {
    let head = 'rgb(243, 247, 255)';
    const ink = (y) => (y < 400 ? head : 'rgb(14, 26, 58)');
    const android = await openPage(root, { plugins: ['SystemBars', 'ScxShell'], respond: pdf, ink });
    try {
      assert.deepEqual(android.native.map(([, , o]) => o), [{ bar: 'NavigationBar', style: 'LIGHT' }, { bar: 'StatusBar', style: 'DARK' }]);
      head = 'rgb(14, 26, 58)';
      android.listeners['window:scroll'].fn();
      android.listeners['window:scroll'].fn();
      assert.deepEqual(android.native.slice(2).map(([, , o]) => o), [{ bar: 'StatusBar', style: 'LIGHT' }], 'only a change is sent');
    } finally {
      android.close();
    }
    const iphone = await openPage(root, { plugins: ['SystemBars', 'Filesystem', 'Share'], respond: pdf, ink });
    try {
      assert.deepEqual(iphone.native.map(([, , o]) => o), [{ bar: 'StatusBar', style: 'LIGHT' }], 'iOS has one style for both bars');
    } finally {
      iphone.close();
    }
  });

  await check('app: a page that is still fading in does not colour the clock; it gets its colour when the page is there', async () => {
    let fading = true;
    const ink = (y) => (fading || y > 400 ? 'rgb(14, 26, 58)' : 'rgb(243, 247, 255)');
    const page = await openPage(root, { plugins: ['SystemBars', 'ScxShell'], respond: pdf, ink, fading: () => fading });
    try {
      page.listeners['window:load'].fn();
      await new Promise((r) => { setTimeout(r, 200); });
      assert.deepEqual(page.native, [], 'nothing is asked of the phone while the pages change places');
      fading = false;
      for (let i = 0; page.native.length < 2 && i < 100; i += 1) await new Promise((r) => { setTimeout(r, 20); });
      assert.deepEqual(page.native.map(([, , o]) => o), [{ bar: 'NavigationBar', style: 'LIGHT' }, { bar: 'StatusBar', style: 'DARK' }]);
    } finally {
      page.close();
    }
  });

  await check('app: where the phone keeps the page away from its bars, as with an older web view, the clock goes by the look of the phone and not by the page', async () => {
    let room = 0;
    const page = await openPage(root, { plugins: ['SystemBars', 'ScxShell'], respond: pdf, ink: () => 'rgb(243, 247, 255)', inset: () => room });
    try {
      assert.deepEqual(page.native.map(([, , o]) => o), [{ bar: 'NavigationBar', style: 'DEFAULT' }, { bar: 'StatusBar', style: 'DEFAULT' }]);
      page.listeners['window:scroll'].fn();
      assert.equal(page.native.length, 2);
      room = 24;
      page.listeners['window:resize'].fn();
      assert.deepEqual(page.native.slice(2).map(([, , o]) => o), [{ bar: 'NavigationBar', style: 'DARK' }, { bar: 'StatusBar', style: 'DARK' }], 'now the page lies behind them');
    } finally {
      page.close();
    }
  });

  await check('app: fingerprint and face sign-in is offered in the app only when the app and the server are set up for each other', async () => {
    const view = (name) => fs.readFileSync(path.join(root, 'views', `${name}.html`), 'utf8');
    const css = (name) => fs.readFileSync(path.join(root, 'public', 'css', ...name), 'utf8');
    assert.match(view('login'), /<button [^>]*id="btn-passkey"[^>]* data-passkey[ >]/);
    assert.match(view('profile'), /<section [^>]*id="passkeys"[^>]* data-passkey[ >]/);
    assert.match(css(['base', 'reset.css']), /html\[data-app\]:not\(\[data-app-passkey\]\) \[data-passkey\] \{ display: none !important; \}/);
    assert.match(css(['pages', 'auth.css']), /html\[data-app\]:not\(\[data-app-passkey\]\) #login-or:has\(~ #btn-university\[hidden\]\) \{ display: none; \}/);
    const offered = async (marks, plugins, extra) => {
      const shell = await loadShell(root, { userAgent: APP_UA, marks, plugins, extra });
      try {
        shell.mod.setUpApp();
        return shell.attrs.has('data-app-passkey');
      } finally {
        shell.restore();
      }
    };
    const able = { PublicKeyCredential: class {} };
    const both = ['data-app', 'data-app-links'];
    assert.equal(await offered(both, ['ScxPasskey'], able), true);
    assert.equal(await offered(['data-app'], ['ScxPasskey'], able), false, 'the server does not know this app');
    assert.equal(await offered(both, ['ScxShell'], able), false, 'the app cannot do it');
    assert.equal(await offered(both, ['ScxPasskey'], {}), false, 'the web view cannot do it');
  });

  const appDir = path.resolve(root, '..', 'app');
  if (!fs.existsSync(path.join(appDir, 'android'))) return;
  const { identityOf, writeIdentity, FILES } = require(path.join(appDir, 'scripts', 'identity.js'));
  const config = JSON.parse(fs.readFileSync(path.join(appDir, 'capacitor.config.json'), 'utf8'));
  const { version } = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));

  await check('app: the Android and iOS projects carry the name, id and version of the app', async () => {
    const me = identityOf(config, version);
    for (const [name, edit] of Object.entries(FILES)) {
      const text = fs.readFileSync(path.join(appDir, name), 'utf8');
      assert.equal(edit(text, me), text, `${name} is out of date: run node scripts/identity.js in app/`);
    }
  });

  await check('app: the page shown without a connection needs no second file, since the app can load only that one, and its "Try again" knows the server', async () => {
    const { onePage, readPart } = require(path.join(appDir, 'scripts', 'server-address.js'));
    const shown = fs.readFileSync(path.join(appDir, 'www', config.server.errorPath), 'utf8').replace(/\r\n/g, '\n');
    assert.doesNotMatch(shown, /<(?:link|script|img)[^>]* (?:src|href)="(?!data:)/);
    assert.equal(shown, onePage(readPart), 'www/offline-page.html is out of date: run node scripts/server-address.js in app/');
    assert.ok(shown.includes(`window.SCX_SERVER_URL = ${JSON.stringify(config.server.url)};`));
    const parts = { 'offline.html': '<link rel="stylesheet" href="a.css"><script src="a.js"></script>', 'a.css': 'b{}\n', 'a.js': 'x = "</script><!--";\n' };
    assert.equal(onePage((n) => parts[n]), '<style>\nb{}\n</style><script>\nx = "\\x3c/script>\\x3c!--";\n</script>');
    assert.throws(() => onePage(() => '<img alt="" src="photo.png">'), /still needs another file/);
  });

  await check('app: another university puts its own name and id in both projects with one sync', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-identity-'));
    try {
      for (const name of Object.keys(FILES)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.copyFileSync(path.join(appDir, name), path.join(dir, name));
      }
      const me = identityOf({ appId: 'th.ac.uni.docs', appName: "Uni's <Docs> & ใบคำร้อง" }, '2.3.4');
      assert.equal(me.code, 20304);
      assert.equal(writeIdentity(dir, me).length, 4);
      assert.deepEqual(writeIdentity(dir, me), [], 'a second run changes nothing');
      const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
      assert.match(read('android/app/build.gradle'), /applicationId "th\.ac\.uni\.docs"/);
      assert.match(read('android/app/build.gradle'), /namespace = "org\.scholaryx\.app"/, 'the package of the Java files stays');
      assert.ok(read('android/app/src/main/res/values/strings.xml').includes("<string name=\"app_name\">Uni\\'s &lt;Docs&gt; &amp; ใบคำร้อง</string>"));
      assert.ok(read('ios/App/App/Info.plist').includes("<string>Uni's &lt;Docs&gt; &amp; ใบคำร้อง</string>"));
      assert.equal(read('ios/App/App.xcodeproj/project.pbxproj').match(/PRODUCT_BUNDLE_IDENTIFIER = th\.ac\.uni\.docs;/g).length, 2);
      for (const appId of ['', 'docs', 'TH.ac.uni', 'th.ac.1uni', 'th.ac.uni"']) assert.throws(() => identityOf({ appId, appName: 'x' }, '1.0.0'), /appId/);
      assert.throws(() => identityOf(config, '1.0'), /version/);
      const statements = (url) => {
        writeIdentity(dir, identityOf({ appId: 'th.ac.uni.docs', appName: 'Docs', server: { url } }, '2.3.4'));
        return /<string name="asset_statements" translatable="false">([^<]*)</.exec(read('android/app/src/main/res/values/strings.xml'))[1];
      };
      assert.equal(statements('https://docs.uni.example'), '[{\\"include\\":\\"https://docs.uni.example/.well-known/assetlinks.json\\"}]');
      assert.equal(statements('http://10.0.2.2:3000'), '[]');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('app: the build tools use a plist reader without the known flaw (5.0.1 or newer), although the Capacitor tools ask for an older one', async () => {
    const { packages } = JSON.parse(fs.readFileSync(path.join(appDir, 'package-lock.json'), 'utf8'));
    const found = Object.entries(packages).filter(([k]) => /(?:^|\/)node_modules\/plist$/.test(k)).map(([, p]) => p.version);
    assert.ok(found.length, 'plist is in the lock file');
    for (const v of found) assert.ok(Number(v.split('.')[0]) > 5 || /^5\.(?:0\.[1-9]|[1-9])/.test(v), `plist is ${v}`);
  });

  await check('app: Android keeps no copy of the app data in a cloud backup, and iOS says why it uses the camera and photos', async () => {
    const manifest = fs.readFileSync(path.join(appDir, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
    assert.match(manifest, /android:allowBackup="false"/);
    assert.match(manifest, /android:dataExtractionRules="@xml\/data_extraction_rules"/);
    const xml = path.join(appDir, 'android', 'app', 'src', 'main', 'res', 'xml');
    const rules = fs.readFileSync(path.join(xml, 'data_extraction_rules.xml'), 'utf8');
    for (const part of ['cloud-backup', 'device-transfer']) {
      const inside = new RegExp(`<${part}>([\\s\\S]*)</${part}>`).exec(rules)[1];
      assert.doesNotMatch(inside, /<include/);
      const left = ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref'].filter((d) => !inside.includes(`<exclude domain="${d}" path="." />`));
      assert.deepEqual(left, [], `${part} still copies ${left.join(', ')}`);
    }
    const shared = [...fs.readFileSync(path.join(xml, 'file_paths.xml'), 'utf8').matchAll(/<([\w-]+-path) name="[^"]*" path="([^"]*)"/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(shared, [['external-files-path', 'Pictures/'], ['cache-path', 'calendar/']], 'other apps can be handed only photos of the camera and the calendar file');
    assert.match(fs.readFileSync(path.join(appDir, 'android', 'app', 'src', 'release', 'AndroidManifest.xml'), 'utf8'), /android:usesCleartextTraffic="false"/);
    const asked = [...manifest.matchAll(/uses-permission android:name="([^"]+)"([^>]*)>/g)].map((m) => [m[1], /tools:node="remove"/.test(m[2])]);
    assert.deepEqual(asked.filter(([, taken]) => !taken).map(([name]) => name), ['android.permission.INTERNET', 'android.permission.CAMERA', 'android.permission.POST_NOTIFICATIONS']);
    assert.deepEqual(asked.filter(([, taken]) => taken).map(([name]) => name), ['android.permission.FOREGROUND_SERVICE']);
    const plist = fs.readFileSync(path.join(appDir, 'ios', 'App', 'App', 'Info.plist'), 'utf8');
    for (const key of ['NSCameraUsageDescription', 'NSPhotoLibraryUsageDescription', 'NSPhotoLibraryAddUsageDescription']) {
      assert.match(plist, new RegExp(`<key>${key}</key>\\s*<string>[^<]*[ก-๙][^<]*[a-z][^<]*</string>`), `${key} is missing or not in both languages`);
    }
  });
}

module.exports = { appFilesChecks };
