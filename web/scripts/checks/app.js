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

/** Runs www/offline.js with a stand-in for the page, the way the app's web view would. */
function runOfflinePage(appDir, { address, historyLength }) {
  const calls = [];
  const listeners = {};
  const button = { addEventListener: (type, fn) => { listeners[`retry:${type}`] = fn; } };
  const window = {
    SCX_SERVER_URL: address,
    addEventListener: (type, fn) => { listeners[`window:${type}`] = fn; },
  };
  const context = {
    window,
    document: { getElementById: (id) => (id === 'retry' ? button : null) },
    location: { replace: (u) => calls.push(['replace', u]), reload: () => calls.push(['reload']) },
    history: { length: historyLength, back: () => calls.push(['back']) },
    navigator: { onLine: true },
    setInterval: () => 0,
    fetch: () => new Promise(() => {}),
  };
  vm.runInNewContext(fs.readFileSync(path.join(appDir, 'www', 'offline.js'), 'utf8'), context);
  return { calls, listeners };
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

  await check('app: sign-in stays in the app only for exact, listed hosts', async () => {
    const { server } = JSON.parse(fs.readFileSync(path.join(appDir, 'capacitor.config.json'), 'utf8'));
    const hosts = server.allowNavigation || [];
    assert.ok(Array.isArray(hosts));
    assert.ok(hosts.includes('login.microsoftonline.com'), 'Microsoft sign-in would open outside the app and never return');
    for (const h of hosts) assert.match(h, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/, `"${h}" is not an exact host name`);
  });
}

module.exports = { appChecks };
