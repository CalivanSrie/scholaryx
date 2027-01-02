// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./fuzz-server');
const { testPort } = require('../lib/ports');
const { softDevice } = require('../lib/soft-device');
const { APP_UA, BROWSER_UA } = require('./app-only');

const ID = 'th.ac.uni.docs';
const keyPrint = () => crypto.randomBytes(32).toString('hex').toUpperCase().match(/../g).join(':');
const originOfKey = (print) => `android:apk-key-hash:${Buffer.from(print.replaceAll(':', ''), 'hex').toString('base64url')}`;

function visitor(port) {
  const at = `http://localhost:${port}`;
  let cookie = '';
  return async (method, address, { body, agent = APP_UA } = {}) => {
    const res = await fetch(`${at}${address}`, {
      method,
      redirect: 'manual',
      headers: { 'User-Agent': agent, Origin: at, Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : { Accept: 'text/html' }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=')) cookie = line.split(';')[0];
    const text = await res.text();
    return { status: res.status, type: res.headers.get('content-type') || '', text, data: /json/.test(res.headers.get('content-type') || '') ? JSON.parse(text) : null };
  };
}

async function walk(port, origin) {
  const call = visitor(port);
  assert.equal((await call('POST', '/api/auth/login', { body: { identifier: '64000001', password: 'scholaryx-demo' } })).status, 200);
  const device = softDevice('localhost', origin);
  const start = await call('POST', '/api/passkeys/register/options', { body: { password: 'scholaryx-demo' } });
  assert.equal(start.status, 200, start.text);
  const added = await call('POST', '/api/passkeys/register/verify', { body: device.register(start.data.publicKey.challenge) });
  if (added.status !== 201) return added.data.error;
  const later = visitor(port);
  const asked = await later('POST', '/api/auth/passkey/options', { body: {} });
  const signedIn = await later('POST', '/api/auth/passkey/verify', { body: device.signIn(asked.data.publicKey.challenge) });
  assert.equal(signedIn.status, 200, signedIn.text);
  assert.equal((await later('GET', '/api/me')).status, 200);
  return 'signed in';
}

async function appPasskeyChecks({ check, root }) {
  const { readAndroidApp, linksOf, originsOf } = require('../../server/lib/android-app');

  await check('app passkeys: SCX_ANDROID_APP takes an app id and key fingerprints, and anything else is refused with a warning', async () => {
    const one = keyPrint();
    const two = keyPrint();
    const warned = [];
    const log = { warn: (text) => warned.push(text) };
    assert.equal(readAndroidApp('', log), null);
    assert.equal(warned.length, 0);
    const app = readAndroidApp(` ${ID}  ${one.toLowerCase()}, ${two},${one}`, log);
    assert.deepEqual(app, { packageName: ID, fingerprints: [one, two] });
    assert.deepEqual(originsOf(app), [originOfKey(one), originOfKey(two)]);
    assert.deepEqual(originsOf(null), []);
    assert.deepEqual(linksOf(app)[0].target, { namespace: 'android_app', package_name: ID, sha256_cert_fingerprints: [one, two] });
    const wrong = [ID, one, `docs ${one}`, `${ID} ${one.slice(3)}`, `${ID} ${one.replaceAll(':', '')}`, `${ID} ${Array.from({ length: 6 }, keyPrint).join(',')}`, `<b>.x ${one}`];
    for (const value of wrong) assert.equal(readAndroidApp(value, log), null, value);
    assert.equal(warned.length, wrong.length);
  });

  await check('app passkeys: the app signed with the known key can add a passkey and sign in with it, and an app signed with another key cannot', async () => {
    const mine = keyPrint();
    const port = await testPort();
    const server = await startServer({ root, port, env: { SCX_ANDROID_APP: `${ID} ${mine}` } });
    try {
      assert.equal(await walk(port, originOfKey(mine)), 'signed in');
      assert.equal(await walk(port, originOfKey(keyPrint())), 'passkey_wrong_site');
      assert.equal(await walk(port, `http://localhost:${port}`), 'signed in', 'browsers go on as before');
      const call = visitor(port);
      for (const agent of [APP_UA, BROWSER_UA, 'Google-Digital-Asset-Links']) {
        const links = await call('GET', '/.well-known/assetlinks.json', { agent });
        assert.equal(links.status, 200, agent);
        assert.equal(links.type, 'application/json');
        assert.deepEqual(links.data[0].target.sha256_cert_fingerprints, [mine]);
        assert.ok(links.data[0].relation.includes('delegate_permission/common.get_login_creds'));
      }
      assert.match((await call('GET', '/login')).text, /<html lang="[a-z]{2}" data-app data-app-links /);
      assert.doesNotMatch((await call('GET', '/login', { agent: BROWSER_UA })).text, /data-app/);
    } finally {
      await server.stop();
    }
  });

  await check('app passkeys: without SCX_ANDROID_APP there is no link file, the app is not told of any, and its key is refused', async () => {
    const port = await testPort();
    const server = await startServer({ root, port });
    try {
      const call = visitor(port);
      assert.equal((await call('GET', '/.well-known/assetlinks.json')).status, 404);
      const page = (await call('GET', '/login')).text;
      assert.match(page, /<html lang="[a-z]{2}" data-app /);
      assert.doesNotMatch(page, /data-app-links/);
      assert.equal(await walk(port, originOfKey(keyPrint())), 'passkey_wrong_site');
    } finally {
      await server.stop();
    }
    assert.match(fs.readFileSync(path.join(root, '..', '.env.example'), 'utf8'), /^SCX_ANDROID_APP=$/m);
  });

  const script = path.join(root, '..', 'app', 'scripts', 'release-android.js');
  if (!fs.existsSync(script)) return;
  await check('app: a release is built from the settings in the private folder, and only for an https address', async () => {
    const { configFor, settingsFolder, versionFor } = require(script);
    const base = JSON.parse(fs.readFileSync(path.join(root, '..', 'app', 'capacitor.config.json'), 'utf8'));
    const made = configFor(base, { url: 'https://docs.uni.example/', appId: ID, appName: 'Docs' });
    assert.deepEqual([made.appId, made.appName, made.server.url, made.server.cleartext, made.appendUserAgent], [ID, 'Docs', 'https://docs.uni.example', false, base.appendUserAgent]);
    assert.deepEqual(made.plugins, { ...base.plugins, ScxServer: { choose: false } }, 'one server unless the settings say otherwise');
    assert.equal(configFor(base, { url: 'https://demo.example', choose: true }).plugins.ScxServer.choose, true);
    assert.equal(base.server.cleartext, true, 'the settings for trying it out stay as they were');
    for (const url of ['', 'http://docs.uni.example', 'https://docs.uni.example/login']) assert.throws(() => configFor(base, { url }), /server\.url/);
    assert.equal(settingsFolder([], { SCX_PRIVATE_DIR: path.join(root, 'x') }), path.join(root, 'x', 'mobile-app'));
    assert.throws(() => settingsFolder(['--help'], {}), /signing key/);
    assert.deepEqual([versionFor('1.1.0', {}), versionFor('1.1.0', { version: '1.1.4' })], ['1.1.0', '1.1.4'], 'an app may have a number of its own');
  });
}

module.exports = { appPasskeyChecks };
