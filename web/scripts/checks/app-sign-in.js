// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { startServer } = require('./fuzz-server');
const { startMockOidc } = require('../lib/mock-oidc');
const { testPort } = require('../lib/ports');
const { APP_UA, BROWSER_UA } = require('./app-only');

const ID = 'th.ac.uni.docs';
const PRINT = Array.from({ length: 32 }, () => 'AB').join(':');
const MINUTE = 60 * 1000;
const LEFT = /^\/login\?app=1#([A-Za-z0-9_-]{43})$/;
const random = () => crypto.randomBytes(32).toString('base64url');
const hashOf = (text) => crypto.hash('sha256', text, 'base64url');

function device() {
  const jar = new Map();
  return {
    jar,
    async call(handler, { query = '', ...rest } = {}) {
      const headers = new Map();
      const out = { status: 200, to: '' };
      const res = {
        getHeader: (k) => headers.get(k.toLowerCase()),
        setHeader: (k, v) => headers.set(k.toLowerCase(), v),
        writeHead(status, more = {}) {
          out.status = status;
          for (const [k, v] of Object.entries(more)) headers.set(k.toLowerCase(), v);
        },
        end() {},
      };
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const req = { method: 'GET', headers: { cookie, host: 'docs.uni.example', 'user-agent': BROWSER_UA }, socket: { remoteAddress: '203.0.113.5' } };
      try {
        out.data = await handler({ req, res, query: new URLSearchParams(query), user: null, ...rest });
      } catch (err) {
        if (!err.code) throw err;
        Object.assign(out, { status: err.status, error: err.code });
      }
      for (const line of [].concat(headers.get('set-cookie') || [])) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(line);
        if (value) jar.set(name, value);
        else jar.delete(name);
      }
      out.to = headers.get('location') || '';
      return out;
    },
  };
}

async function site(fn, { androidApp = { packageName: ID, fingerprints: [PRINT] } } = {}) {
  const idp = await startMockOidc();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-app-sign-in-'));
  const user = { id: 'u1', studentId: '64000001', email: 'jirayu.j@example.edu', name: 'Jirayu', role: 'student', active: true };
  const db = {
    findUserById: async (id) => (id === user.id ? user : null),
    findUserByLogin: async (login) => (login === user.email ? user : null),
    findUserBySsoSubject: async (subject) => (user.ssoSubject === subject ? user : null),
    updateUser: async (id, patch) => Object.assign(user, patch),
  };
  const settings = {
    privateDir: dir, audit() {}, secret: () => idp.clientSecret,
    get: () => ({ auth: { sso: { enabled: true, provider: 'other', issuer: idp.issuer, clientId: idp.clientId, matchBy: 'email' } } }),
  };
  const w = { idp, user, opened: [], second: [], noted: [], routes: {} };
  require('../../server/api/sso').register((method, address, handler) => { w.routes[`${method} ${address}`] = handler; }, {
    db, settings, config: { app: { server: {}, security: {}, androidApp }, branding: {} }, secureCookies: () => false,
    auth: { async startSession(res, person) { w.opened.push(person.id); } },
    secondStep: { async begin(res, person) { w.second.push(person.id); } },
    signIns: { record: (req, person, outcome) => w.noted.push(outcome) },
    access: { homePath: () => '/home', holdsRole: () => true, heldPermissions: () => [], holdsPrivileged: () => false },
  });
  w.start = (browser, app) => browser.call(w.routes['GET /api/auth/sso'], { query: `app=${encodeURIComponent(app)}` });
  w.confirm = async (browser, proof) => {
    const start = await w.start(browser, hashOf(proof));
    assert.ok(start.to.startsWith(`${idp.issuer}/authorize?`), start.to);
    const back = new URL((await fetch(start.to, { redirect: 'manual' })).headers.get('location'));
    return browser.call(w.routes['GET /api/auth/sso/callback'], { query: back.search.slice(1) });
  };
  w.redeem = (app, body) => app.call(w.routes['POST /api/auth/sso/app'], { body });
  try {
    await fn(w);
  } finally {
    idp.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function later(ms, fn) {
  const { now } = Date;
  Date.now = () => now.call(Date) + ms;
  try {
    return await fn();
  } finally {
    Date.now = now;
  }
}

async function pageModule(root, { agent, plugins = [], answer = {} }, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-app-sign-in-js-'));
  const asked = [];
  const sent = [];
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const window = { Capacitor: { PluginHeaders: plugins.map((name) => ({ name })), nativePromise: async (...call) => { asked.push(call); return answer; } }, sent };
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true, writable: true });
  try {
    const file = path.join(dir, 'app-sign-in.mjs');
    fs.writeFileSync(file, fs.readFileSync(path.join(root, 'public', 'js', 'core', 'app-sign-in.js'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(dir, 'api.js'), "export const api = async (address, options) => { window.sent.push([address, options.body]); return { home: '/home' }; };");
    fs.writeFileSync(path.join(dir, 'app-shell.js'), `export const inApp = ${/ScholaryxApp/.test(agent)};`);
    fs.writeFileSync(path.join(dir, 'dom.js'), 'export const h = (tag, attrs, ...children) => ({ tag, attrs, children });');
    fs.writeFileSync(path.join(dir, 'i18n.js'), 'export const t = (key) => key;');
    await fn(await import(pathToFileURL(file).href), { asked, sent });
  } finally {
    if (saved) Object.defineProperty(globalThis, 'window', saved);
    else delete globalThis.window;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function appSignInChecks({ check, root }) {
  await check('app sign-in: the browser confirms the university account and is not signed in itself; the app gets the session with the proof it kept, once', async () => {
    await site(async (w) => {
      const [browser, app, proof] = [device(), device(), random()];
      const back = await w.confirm(browser, proof);
      const [, code] = LEFT.exec(back.to) || [];
      assert.ok(code, back.to);
      assert.deepEqual([w.opened, w.noted, browser.jar.size], [[], [], 0], 'nothing is opened in the browser');
      const done = await w.redeem(app, { code, proof });
      assert.deepEqual([done.data, w.opened, w.noted], [{ home: '/home' }, ['u1'], [{ method: 'sso', ok: true }]]);
      assert.deepEqual([(await w.redeem(app, { code, proof })).error, w.opened.length], ['app_sign_in_expired', 1], 'used up');
    });
  });

  await check('app sign-in: a code is worth nothing without the proof, after one wrong try or after 2 minutes, and an address made by hand starts nothing', async () => {
    await site(async (w) => {
      const codeOf = async (proof) => LEFT.exec((await w.confirm(device(), proof)).to)[1];
      const proof = random();
      const seen = await codeOf(proof);
      assert.equal((await w.redeem(device(), { code: seen, proof: random() })).error, 'app_sign_in_expired', 'someone who saw the code');
      assert.equal((await w.redeem(device(), { code: seen, proof })).error, 'app_sign_in_expired', 'one wrong try ends it');
      const slow = await codeOf(proof);
      await later(2 * MINUTE + 1000, async () => assert.equal((await w.redeem(device(), { code: slow, proof })).error, 'app_sign_in_expired', 'too late'));
      const inTime = await codeOf(proof);
      await later(2 * MINUTE - 5000, async () => assert.equal((await w.redeem(device(), { code: inTime, proof })).status, 200));
      for (const body of [undefined, {}, { code: seen }, { proof }, { code: [seen], proof }, { code: { a: 1 }, proof: 1 }, { code: hashOf(proof), proof }]) {
        assert.equal((await w.redeem(device(), body)).error, 'app_sign_in_expired', JSON.stringify(body));
      }
      for (const odd of [[proof], { 0: proof }, 7, null, true]) assert.equal((await w.redeem(device(), { code: await codeOf(proof), proof: odd })).error, 'app_sign_in_expired', JSON.stringify(odd));
      for (const bad of ['', 'short', `${hashOf(proof)}x`, `${hashOf(proof).slice(1)}/`]) assert.equal((await w.start(device(), bad)).to, '/login?sso=failed', bad);
      assert.equal(w.opened.length, 1);
    });
    await site(async (w) => {
      assert.equal((await w.start(device(), hashOf(random()))).to, '/login?sso=failed', 'a server that knows no app');
      assert.ok((await device().call(w.routes['GET /api/auth/sso'])).to.startsWith(w.idp.issuer), 'the website goes on as before');
    }, { androidApp: null });
  });

  await check('university sign-in: another website cannot start it, an address made up in Host is never sent to the provider, and no more is asked for than is used', async () => {
    const { scopesOf, redirectUriFor } = require('../../server/api/sso');
    await site(async (w) => {
      const start = (headers) => {
        const browser = device();
        const req = { method: 'GET', headers: { host: 'docs.uni.example', 'user-agent': BROWSER_UA, ...headers }, socket: { remoteAddress: '203.0.113.5' } };
        return browser.call(w.routes['GET /api/auth/sso'], { req }).then((r) => ({ to: r.to, cookies: browser.jar.size }));
      };
      for (const from of ['cross-site', 'same-site']) assert.deepEqual(await start({ 'sec-fetch-site': from }), { to: '/login', cookies: 0 }, from);
      for (const from of [undefined, 'none', 'same-origin']) assert.ok((await start({ 'sec-fetch-site': from })).to.startsWith(w.idp.issuer), String(from));
      for (const host of ['evil.example/x', 'evil.example?', 'a b', 'user@evil.example', '']) assert.deepEqual(await start({ host }), { to: '/login?sso=failed', cookies: 0 }, host);
      const there = new URL((await start({})).to).searchParams;
      assert.equal(there.get('redirect_uri'), 'http://docs.uni.example/api/auth/sso/callback');
      assert.equal(there.get('scope'), 'openid email profile');
      const app = device();
      const req = { method: 'GET', headers: { host: 'docs.uni.example', 'sec-fetch-site': 'cross-site' }, socket: { remoteAddress: '203.0.113.5' } };
      assert.ok((await app.call(w.routes['GET /api/auth/sso'], { req, query: `app=${hashOf(random())}` })).to.startsWith(w.idp.issuer), 'the app opens the browser from outside');
    });
    const fixed = { get: () => ({ site: { publicUrl: 'https://docs.uni.example' } }) };
    assert.equal(redirectUriFor({ headers: { host: 'evil.example/x' }, socket: {} }, fixed, { app: {} }), 'https://docs.uni.example/api/auth/sso/callback');
    assert.equal(scopesOf({ provider: 'google' }), 'openid email');
    assert.equal(scopesOf({ provider: 'google', studentIdClaim: 'sid' }), 'openid email profile');
    assert.equal(scopesOf({ provider: 'microsoft' }), 'openid email profile');
    assert.equal(scopesOf({ provider: 'other', scopes: 'openid offline_access student' }), 'openid student');
  });

  await check('app sign-in: the second step is asked for in the app, a disabled account stays out, and a problem in the browser leads back to the app', async () => {
    await site(async (w) => {
      const [app, proof] = [device(), random()];
      const codeNow = async () => LEFT.exec((await w.confirm(device(), proof)).to)[1];
      w.user.twoFactor = { enabled: true };
      assert.deepEqual([(await w.redeem(app, { code: await codeNow(), proof })).data, w.second, w.opened], [{ twoFactor: true }, ['u1'], []]);
      w.user.twoFactor = null;
      const code = await codeNow();
      w.user.active = false;
      assert.deepEqual([(await w.redeem(app, { code, proof })).error, w.opened], ['account_disabled', []], 'disabled between the two steps');
      assert.equal((await w.confirm(device(), proof)).to, '/login?sso=account_disabled&app=1');
      w.user.active = true;
      w.idp.state.tweak = { deny: true };
      assert.equal((await w.confirm(device(), proof)).to, '/login?sso=cancelled&app=1');
      w.idp.state.tweak = { badSig: true };
      assert.equal((await w.confirm(device(), proof)).to, '/login?sso=failed&app=1');
    });
  });

  await check('app sign-in: the pages hear of the app only while Google is the provider, it answers, and SCX_ANDROID_APP is set', async () => {
    const file = path.join(root, 'server', 'api', 'home.js');
    const sso = require('../../server/api/sso');
    const { isSsoUsable } = sso;
    const before = require.cache[file];
    const authFor = async ({ agent = APP_UA, provider = 'google', usable = true, androidApp = { packageName: ID, fingerprints: [PRINT] } }) => {
      sso.isSsoUsable = async () => usable;
      delete require.cache[file];
      try {
        let handler;
        const settings = { get: () => ({ auth: { sso: { provider } }, academics: {} }), secret: () => '' };
        require(file).register((method, address, fn) => { if (address === '/api/branding') handler = fn; }, {
          db: {}, config: { app: { androidApp }, branding: {} }, settings, access: {}, mail: null, features: { list: () => ['signin', 'sso'], on: () => false },
        });
        return (await handler({ req: { headers: { 'user-agent': agent } } })).auth;
      } finally {
        sso.isSsoUsable = isSsoUsable;
        delete require.cache[file];
        if (before) require.cache[file] = before;
      }
    };
    const shown = async (given) => { const auth = await authFor(given); return [auth.sso, auth.ssoApp]; };
    assert.deepEqual(await shown({}), [false, ID], 'in the app: only the way through the browser');
    assert.deepEqual(await shown({ agent: BROWSER_UA }), [true, ID], 'in the browser: the button as before, and the app to go back to');
    assert.deepEqual(await shown({ provider: 'microsoft' }), [true, undefined], 'opens inside the app as before');
    assert.deepEqual(await shown({ usable: false }), [false, undefined]);
    assert.deepEqual(await shown({ androidApp: null }), [false, undefined]);
  });

  await check('app sign-in: only an app that can come back starts it; the proof goes to the server and never into the link, and the link opens that one app', async () => {
    const code = random();
    await pageModule(root, { agent: APP_UA, plugins: ['ScxShell', 'ScxSignIn'], answer: { proof: 'kept', next: '/status' } }, async (page, { asked, sent }) => {
      await page.starter()('/status');
      assert.deepEqual(await page.finish(code), { home: '/home', next: '/status' });
      assert.deepEqual(asked, [['ScxSignIn', 'start', { next: '/status' }], ['ScxSignIn', 'finish', {}]]);
      assert.deepEqual(sent, [['/auth/sso/app', { code, proof: 'kept' }]]);
      assert.equal(page.wayBack(ID, code)[0].attrs.href, `intent://signed-in?code=${code}#Intent;scheme=scholaryx;package=${ID};end`);
      for (const bad of ['', 'x', `${code};package=evil`, `${code}#`]) assert.equal(page.wayBack(ID, bad)[0].attrs.href, `intent://signed-in#Intent;scheme=scholaryx;package=${ID};end`, bad);
      for (const [state, says] of [['hidden', undefined], ['visible', 'login.app.stuck']]) {
        const [button, stuck] = page.wayBack(ID, code);
        const waits = [];
        const { setTimeout: real } = globalThis;
        Object.assign(globalThis, { setTimeout: (fn, ms) => waits.push([fn, ms]), document: { visibilityState: state } });
        try {
          button.attrs.onclick();
          assert.ok(waits.length === 1 && waits[0][1] >= 2000, 'the app gets time to open');
          waits[0][0]();
        } finally {
          Object.assign(globalThis, { setTimeout: real });
          delete globalThis.document;
        }
        assert.equal(stuck.textContent, says, `the page is ${state}`);
      }
    });
    await pageModule(root, { agent: APP_UA, plugins: ['ScxShell'] }, async (page) => assert.equal(page.starter(), null, 'an older app keeps the button hidden'));
    await pageModule(root, { agent: BROWSER_UA, plugins: ['ScxSignIn'] }, async (page) => assert.equal(page.starter(), null, 'a browser'));
  });

  await check('app sign-in: a browser that is signed in already still shows the way back to the app instead of its own home page', async () => {
    const port = await testPort();
    const server = await startServer({ root, port, env: { SCX_ANDROID_APP: `${ID} ${PRINT}` } });
    try {
      const at = `http://localhost:${port}`;
      const ask = (address, options = {}) => fetch(`${at}${address}`, { redirect: 'manual', ...options, headers: { Origin: at, 'User-Agent': BROWSER_UA, Accept: 'text/html', ...options.headers } });
      const signedIn = await ask('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: '64000001', password: 'scholaryx-demo' }) });
      assert.equal(signedIn.status, 200);
      const Cookie = signedIn.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
      assert.equal((await ask('/login', { headers: { Cookie } })).headers.get('location'), '/home');
      const page = await ask('/login?app=1', { headers: { Cookie } });
      assert.equal(page.status, 200);
      assert.match(await page.text(), /id="login-form"/);
      assert.equal((await ask(`/api/auth/sso?app=${hashOf('x')}`)).status, 404, 'a university sign-in that is off has no address');
    } finally {
      await server.stop();
    }
  });

  const app = path.join(root, '..', 'app', 'android', 'app', 'src', 'main');
  if (!fs.existsSync(app)) return;
  await check('app sign-in: the page, the app and its manifest use the same link and name, and the app opens it only on its own server and only while it waits for one', () => {
    const page = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'app-sign-in.js'), 'utf8');
    const plugin = fs.readFileSync(path.join(app, 'java', 'org', 'scholaryx', 'app', 'SignInPlugin.java'), 'utf8');
    const activity = fs.readFileSync(path.join(app, 'java', 'org', 'scholaryx', 'app', 'MainActivity.java'), 'utf8');
    const manifest = fs.readFileSync(path.join(app, 'AndroidManifest.xml'), 'utf8');
    assert.match(manifest, /<category android:name="android\.intent\.category\.BROWSABLE" \/>\s*<data android:scheme="scholaryx" android:host="signed-in" \/>/);
    assert.match(page, /intent:\/\/signed-in\$\{key\}#Intent;scheme=scholaryx;/);
    assert.ok(plugin.includes('scholaryx://signed-in\\\\?code=([A-Za-z0-9_-]{43})'));
    assert.ok(plugin.includes('@CapacitorPlugin(name = "ScxSignIn")') && page.includes("nativePromise('ScxSignIn'") && activity.includes('registerPlugin(SignInPlugin.class)'));
    assert.match(plugin, /new Intent\(Intent\.ACTION_VIEW, Uri\.parse\(page\)\)\.addCategory\(Intent\.CATEGORY_BROWSABLE\)/, 'without it a phone with twin apps opens the twin of the browser, which cannot open the app again');
    assert.match(activity, /!SignInPlugin\.isWaiting\(\)\) \{\s*return;\s*\}\s*String page = SignInPlugin\.pageFor\(intent\.getDataString\(\), getBridge\(\)\.getServerUrl\(\)\);/);
  });
}

module.exports = { appSignInChecks };
