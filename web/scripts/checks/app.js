'use strict';

/**
 * The mobile app shell (../app), without a phone:
 *   - the offline page's "Try again" opens the server's address, also when the very first start failed
 *     (its history then holds only the offline page, so going back or reloading would show it again)
 *   - www/server-address.js matches server.url in capacitor.config.json
 *   - the web view may open only exact, listed sign-in hosts besides the server, never "*" or a wildcard
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { assertLinear } = require('../lib/growth');

/** Runs www/offline.js with a stand-in for the page, the way the app's web view would. */
function runOfflinePage(appDir, { address, historyLength }) {
  const calls = [];
  const listeners = {};
  const button = { addEventListener: (type, fn) => { listeners[`retry:${type}`] = fn; } };
  const window = {
    SCX_SERVER_URL: address,
    addEventListener: (type, fn) => { listeners[`window:${type}`] = fn; },
  };
  const reason = { textContent: '', hidden: true };
  const change = { hidden: true, addEventListener: (type, fn) => { listeners[`change:${type}`] = fn; } };
  window.Capacitor = { nativePromise: async (...args) => { calls.push(args); } };
  const context = {
    window,
    document: { getElementById: (id) => ({ retry: button, reason, change })[id] || null },
    location: { replace: (u) => calls.push(['replace', u]), reload: () => calls.push(['reload']) },
    history: { length: historyLength, back: () => calls.push(['back']) },
    navigator: { onLine: true },
    setInterval: () => 0,
    fetch: () => new Promise(() => {}),
  };
  vm.runInNewContext(fs.readFileSync(path.join(appDir, 'www', 'offline.js'), 'utf8'), context);
  return { calls, listeners, window, reason, change };
}

async function runWelcome(appDir, { info, language = 'en-US', answer = async () => {}, plugin = true }) {
  const els = {};
  const el = (id) => {
    if (!els[id]) els[id] = { id, hidden: ['welcome', 'problem', 'demo-box'].includes(id), value: '', textContent: '', attrs: {}, on: {}, addEventListener(type, fn) { this.on[type] = fn; }, setAttribute(n, v) { this.attrs[n] = v; }, removeAttribute(n) { delete this.attrs[n]; } };
    return els[id];
  };
  const asked = [];
  const label = { textContent: '', getAttribute: () => 'label' };
  const picks = Object.fromEntries(['en', 'th'].map((code) => [code, { getAttribute: () => code, setAttribute(n, v) { this[n] = v; } }]));
  const document = { getElementById: el, documentElement: {}, querySelectorAll: (s) => (s === '[data-lang]' ? Object.values(picks) : [label]) };
  const nativePromise = async (name, method, options) => {
    asked.push([name, method, { ...options }]);
    return method === 'info' ? info : answer(options);
  };
  vm.runInNewContext(fs.readFileSync(path.join(appDir, 'www', 'welcome.js'), 'utf8'), { document, navigator: { language }, window: { Capacitor: { PluginHeaders: plugin ? [{ name: 'ScxServer' }] : [], nativePromise } } });
  const settle = () => new Promise((r) => setTimeout(r, 5));
  await settle();
  return { el, asked, label, picks, document, settle };
}

async function appChecks({ check, root }) {
  const appDir = path.resolve(root, '..', 'app');
  if (!fs.existsSync(path.join(appDir, 'capacitor.config.json'))) return; // a web-only copy has no app folder

  await check('app: "Try again" on the offline page opens the server, also after a failed first start', async () => {
    const first = runOfflinePage(appDir, { address: 'https://docs.uni.example', historyLength: 1 });
    first.listeners['retry:click']();
    assert.deepEqual(first.calls, [['replace', 'https://docs.uni.example']], 'it reloaded the offline page itself');
    first.listeners['window:online']();
    assert.equal(first.calls.length, 2, 'back online tries again');
    const unknown = runOfflinePage(appDir, { address: 'javascript:alert(1)', historyLength: 1 });
    unknown.listeners['retry:click']();
    assert.deepEqual(unknown.calls, [['reload']], 'only an http or https address is opened');
  });

  await check('app: the offline page has the address in capacitor.config.json', async () => {
    const { addressFile, readConfig } = require(path.join(appDir, 'scripts', 'server-address.js'));
    const config = readConfig();
    assert.equal(fs.readFileSync(path.join(appDir, 'www', 'server-address.js'), 'utf8').replace(/\r\n/g, '\n'), addressFile(config),
      'www/server-address.js is out of date: run npm run sync in app/');
    assert.match(fs.readFileSync(path.join(appDir, 'www', 'offline.html'), 'utf8'), /<script src="server-address\.js"><\/script>\s*<script src="offline\.js">/);
    assert.match(addressFile({ server: { url: 'javascript:alert(1)' } }), /= "";/);
  });

  await check('app: the offline page names the cause, and Android shows it only for a lost connection or a server that is down', async () => {
    const page = runOfflinePage(appDir, { address: 'https://docs.uni.example', historyLength: 1 });
    page.window.scxReason('HTTP 502');
    assert.deepEqual(page.reason, { textContent: 'HTTP 502', hidden: false });
    page.window.scxReason('');
    assert.equal(page.reason.hidden, true);
    const read = (...p) => fs.readFileSync(path.join(appDir, ...p), 'utf8');
    assert.match(read('www', 'offline.html'), /id="reason" hidden>/);
    const java = ['android', 'app', 'src', 'main', 'java', 'org', 'scholaryx', 'app'];
    assert.match(read(...java, 'MainActivity.java'), /setWebViewClient\(new ShellWebViewClient\(getBridge\(\)\)\)/);
    assert.match(read(...java, 'ShellWebViewClient.java'), /return status >= 500;/, 'a page the server answers with 4xx is shown as it is');
    assert.match(read(...java, 'ShellWebViewClient.java'), /if \(isAheadOfTime\(request\.getRequestHeaders\(\), response\.getResponseHeaders\(\)\)\) \{\s*return;/, 'a refused prefetch (Cloudflare answers 503) does not hide the page on screen');
  });

  await check('app: what keeps a person signed in is written down when the app goes to the back, so closing it right after signing in does not sign the person out', () => {
    const java = fs.readFileSync(path.join(appDir, 'android', 'app', 'src', 'main', 'java', 'org', 'scholaryx', 'app', 'MainActivity.java'), 'utf8');
    const pause = /public void onPause\(\) \{([\s\S]*?)\n {4}\}/.exec(java);
    assert.ok(pause, 'MainActivity.java answers when the app goes to the back');
    assert.match(pause[1], /super\.onPause\(\);[\s\S]*CookieManager\.getInstance\(\)\.flush\(\);/);
  });

  await check('app masvs 24 28: every part of the phone a page can ask for answers only the chosen server and the app itself, and a notice is kept only for the key that is still signed in', () => {
    const folder = path.join(appDir, 'android', 'app', 'src', 'main', 'java', 'org', 'scholaryx', 'app');
    const open = [];
    let methods = 0;
    for (const name of fs.readdirSync(folder).filter((f) => f.endsWith('Plugin.java'))) {
      for (const part of fs.readFileSync(path.join(folder, name), 'utf8').split('@PluginMethod').slice(1)) {
        methods += 1;
        const body = part.slice(0, part.search(/\r?\n {4}\}/));
        if (!/OwnPage\.(only|isAt)\(/.test(body) && !/getHost\(\)\.equals\(page\.getHost\(\)\)/.test(body)) open.push(`${name} ${(/void (\w+)\(/.exec(part) || [])[1]}`);
      }
    }
    assert.ok(methods >= 17, `${methods} methods were read`);
    assert.deepEqual(open, []);
    const worker = fs.readFileSync(path.join(folder, 'NoticeWorker.java'), 'utf8');
    assert.match(worker, /if \(!store\.keepFor\(key, [\s\S]*?return;\s*\}\s*board\.show\(fresh\);\s*if \(!key\.equals\(store\.key\(\)\)\) \{\s*board\.takeBack\(fresh\);/);
  });

  await check('app: a phone whose web view is too old for the pages is asked to update it, instead of a sign-in page that does nothing', () => {
    const { readConfig, addressFile } = require(path.join(appDir, 'scripts', 'server-address.js'));
    const config = readConfig();
    const oldest = config.android.minWebViewVersion;
    assert.equal(oldest, 113, 'the oldest one the pages were tried in');
    assert.match(addressFile(config), new RegExp(`SCX_MIN_WEBVIEW = ${oldest};`));
    const open = (android, chrome) => {
      const parts = { away: { hidden: false }, old: { hidden: true }, update: { href: 'market://details?id=com.google.android.webview' } };
      const tries = [];
      const window = { SCX_MIN_WEBVIEW: oldest, SCX_SERVER_URL: 'https://docs.uni.example', addEventListener: (type) => tries.push(type) };
      vm.runInNewContext(fs.readFileSync(path.join(appDir, 'www', 'offline.js'), 'utf8'), {
        window, document: { getElementById: (id) => parts[id] || { addEventListener() {} } }, setInterval: () => tries.push('timer'), fetch() {},
        navigator: { onLine: true, userAgent: `Mozilla/5.0 (Linux; Android ${android}; Phone; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/${chrome}.0.1.2 Mobile Safari/537.36 ScholaryxApp/1` },
      });
      return [parts.old.hidden, parts.away.hidden, parts.update.href.split('=')[1], tries.length];
    };
    assert.deepEqual(open('8.0.0', 69), [false, true, 'com.android.chrome', 0], 'Android 8 and 9 show pages with Chrome');
    assert.deepEqual(open('14', oldest - 1), [false, true, 'com.google.android.webview', 0]);
    assert.deepEqual(open('14', oldest).slice(0, 2), [true, false]);
    const page = fs.readFileSync(path.join(appDir, 'www', config.server.errorPath), 'utf8');
    assert.match(page, /<main class="box" id="old" hidden>[\s\S]*?id="update" href="market:\/\/details\?id=/);
    assert.match(page, /\.box\[hidden\]/);
  });

  await check('app: on the pages inside the app the clock of the phone can be read, also where they do not lie behind it', () => {
    const settle = (height, plugins = ['SystemBars']) => {
      const asked = [];
      const on = {};
      vm.runInNewContext(fs.readFileSync(path.join(appDir, 'www', 'bars.js'), 'utf8'), {
        window: { addEventListener: (type, fn) => { on[type] = fn; }, Capacitor: { PluginHeaders: plugins.map((name) => ({ name })), nativePromise: async (...all) => { asked.push(JSON.parse(JSON.stringify(all))); } } },
        document: { createElement: () => ({ style: {}, getBoundingClientRect: () => ({ height: height() }) }), documentElement: { appendChild() {}, removeChild() {} } },
      });
      for (const type of ['load', 'resize', 'resize']) if (on[type]) on[type]();
      return asked;
    };
    assert.deepEqual(settle(() => 0), [['SystemBars', 'setStyle', { style: 'DEFAULT' }]]);
    let step = 0;
    assert.deepEqual(settle(() => (step += 1) > 1 ? 24 : 0).map(([, , o]) => o.style), ['DEFAULT', 'DARK'], 'light letters once the dark page is behind them');
    assert.deepEqual(settle(() => 24, ['ScxServer']), []);
    for (const file of ['index.html', 'offline.html']) assert.match(fs.readFileSync(path.join(appDir, 'www', file), 'utf8'), /<script src="bars\.js"><\/script>/, file);
  });

  await check('app: the back button of the phone closes an open dialog first, and only then goes back or puts the app away', () => {
    const java = fs.readFileSync(path.join(appDir, 'android', 'app', 'src', 'main', 'java', 'org', 'scholaryx', 'app', 'MainActivity.java'), 'utf8');
    const found = java.match(/CLOSE_TOP_DIALOG =([\s\S]*?);\r?\n/);
    assert.ok(found, 'MainActivity.java asks the page about an open dialog');
    const script = [...found[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join('');
    const press = (dialogs) => new Function('document', 'Event', `return ${script};`)(
      { querySelectorAll: () => dialogs }, class { constructor(type, init) { Object.assign(this, { type }, init); } });
    const dialog = (refuses) => ({ closed: 0, seen: [], dispatchEvent(e) { this.seen.push([e.type, e.cancelable]); return !refuses; }, close() { this.closed += 1; } });
    assert.equal(press([]), false, 'without a dialog the page goes back');
    const [under, top, kept] = [dialog(false), dialog(false), dialog(true)];
    assert.equal(press([under, top]), true);
    assert.deepEqual([under.closed, top.closed, top.seen], [0, 1, [['cancel', true]]], 'only the dialog on top closes');
    assert.equal(press([kept]), true);
    assert.equal(kept.closed, 0, 'a notice that must be read stays');
    const back = java.slice(java.indexOf('handleOnBackPressed'));
    assert.ok(back.indexOf('evaluateJavascript(CLOSE_TOP_DIALOG') < back.indexOf('canGoBack()'), 'the dialog is asked for before going back');
    assert.match(back, /"true"\.equals\(closed\)\) \{\s*return;/);
  });

  await check('app: without a connection "Try again" opens the chosen server, and "Change server" is there only when the app may choose', async () => {
    const page = runOfflinePage(appDir, { address: 'https://demo.example', historyLength: 1 });
    page.window.scxReason('HTTP 502', 'https://docs.uni.example', false);
    assert.equal(page.change.hidden, true);
    page.window.scxReason('HTTP 502', 'https://docs.uni.example', true);
    assert.equal(page.change.hidden, false);
    page.listeners['retry:click']();
    page.listeners['change:click']();
    assert.deepEqual(JSON.parse(JSON.stringify(page.calls)), [['replace', 'https://docs.uni.example'], ['ScxServer', 'change', {}]]);
  });

  await check('app: the first page asks for the address of the university or opens the demo, and says in words why an address is refused', async () => {
    const info = { choose: true, demo: 'https://demo.example', last: 'https://docs.uni.example' };
    const page = await runWelcome(appDir, { info, answer: async ({ address }) => { if (address === 'evil.example') throw Object.assign(new Error('x'), { code: 'not_scholaryx' }); } });
    assert.deepEqual([page.el('welcome').hidden, page.el('unset').hidden, page.el('demo-box').hidden, page.el('address').value], [false, true, false, 'docs.uni.example']);
    page.el('address').value = 'evil.example';
    page.el('server-form').on.submit({ preventDefault() {} });
    await page.settle();
    assert.equal(page.el('problem').hidden, false);
    assert.match(page.el('problem').textContent, /not a Scholaryx system/);
    assert.equal(page.el('connect').disabled, false, 'another address can be tried');
    page.el('demo').on.click();
    await page.settle();
    assert.deepEqual(page.asked.slice(1), [['ScxServer', 'use', { address: 'evil.example' }], ['ScxServer', 'use', { address: 'https://demo.example' }]]);
    const thai = await runWelcome(appDir, { info, language: 'th-TH' });
    assert.equal(thai.document.documentElement.lang, 'th');
    assert.match(thai.label.textContent, /[ก-๙]/);
    for (const other of [{ info: { choose: false } }, { info, plugin: false }]) assert.equal((await runWelcome(appDir, other)).el('welcome').hidden, true, 'an app of one university keeps its own server');
  });

  await check('app: the first page can be read in Thai or English, takes the choice along to the server and remembers it', async () => {
    const info = { choose: true, demo: 'https://demo.example', last: '' };
    const page = await runWelcome(appDir, { info, language: 'th-TH' });
    assert.deepEqual([page.picks.en['aria-pressed'], page.picks.th['aria-pressed']], ['false', 'true']);
    page.el('lang').on.click({ target: page.picks.en });
    assert.equal(page.document.documentElement.lang, 'en');
    assert.match(page.label.textContent, /university/);
    assert.deepEqual([page.picks.en['aria-pressed'], page.picks.th['aria-pressed']], ['true', 'false']);
    page.el('lang').on.click({ target: { getAttribute: () => null } });
    assert.equal(page.document.documentElement.lang, 'en', 'a tap beside the buttons changes nothing');
    page.el('demo').on.click();
    assert.deepEqual(page.asked.at(-1), ['ScxServer', 'use', { address: 'https://demo.example', lang: 'en' }]);
    const back = await runWelcome(appDir, { info: { ...info, lang: 'en' }, language: 'th-TH' });
    assert.equal(back.document.documentElement.lang, 'en', 'the language used on the server last time');
    assert.match(fs.readFileSync(path.join(appDir, 'www', 'index.html'), 'utf8'), /id="lang" role="group"[^>]*>\s*<button type="button" data-lang="en"[^>]*>EN<\/button>\s*<button type="button" data-lang="th"[^>]*>TH<\/button>/);
  });

  await check('app: sign-in stays in the app only for exact, listed hosts', async () => {
    const { server } = JSON.parse(fs.readFileSync(path.join(appDir, 'capacitor.config.json'), 'utf8'));
    const hosts = server.allowNavigation || [];
    assert.ok(Array.isArray(hosts));
    assert.ok(hosts.includes('login.microsoftonline.com'), 'Microsoft sign-in would open outside the app and never return');
    for (const h of hosts) assert.match(h, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/, `"${h}" is not an exact host name`);
  });

  await check('app: the time to tell a public page from its address grows only with the length of the address, also for many slashes', async () => {
    const { isPublicPage } = require(path.join(root, 'server', 'lib', 'app-client.js'));
    await assertLinear('slashes', (n) => `${'/'.repeat(n)}x`, (address) => isPublicPage(address, 'edu'));
    for (const address of ['/news', '/news///', '//', '/edu//', '/edu/12/', '/apply/']) assert.equal(isPublicPage(address, 'edu'), true, address);
    for (const address of ['/news//x', '/home/', '//news']) assert.equal(isPublicPage(address, 'edu'), false, address);
  });
}

module.exports = { appChecks };
