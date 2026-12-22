'use strict';

/**
 * Allowed network addresses and limits from the back office, on a server of its own that sits "behind a
 * proxy" (trustProxy on), so each call can come from a different address:
 *   - the visitor's address is the last X-Forwarded-For entry; a made-up earlier entry does not count
 *   - addresses and ranges are checked (IPv4, IPv6, IPv4 written as IPv6); too-wide ranges are refused
 *   - turning on "back office only from listed addresses" is refused when it would lock out the admin
 *   - once on, other addresses get 403 from every /api/admin/ call (and it is logged), other pages still work
 *   - listed addresses get their own limits; limit changes apply at once without a restart
 *   - odd values (wrong types, objects that cannot become text) get a 400 and nothing is saved
 *   - behind Cloudflare only CF-Connecting-IP from this computer counts; a hop count picks a deeper entry
 *   - IPv6 addresses count per /64 in the limits; the allowlist still matches the exact address
 *   - the lock covers every call an admin account makes (sign-out still works), not staff or students
 *   - many wrong passwords for one account from many addresses make it wait, but not from where it signed in before
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createNetwork, parseEntry, normalizeIp, limitKeyOf } = require('../../server/lib/network');
const { clientIp, proxySettingsOf, useProxySettings } = require('../../server/lib/security');
const { createRateLimiter } = require('../../server/lib/rate-limit');
const { testPort, waitForServer } = require('../lib/ports');

async function networkChecks({ check, root }) {
  await check('network: addresses and ranges are read and matched correctly', async () => {
    assert.deepEqual(parseEntry('203.0.113.0/24'), { address: '203.0.113.0', prefix: 24, family: 'ipv4' });
    assert.deepEqual(parseEntry('::ffff:198.51.100.7'), { address: '198.51.100.7', prefix: null, family: 'ipv4' });
    assert.equal(parseEntry('2001:db8::/48').family, 'ipv6');
    assert.equal(parseEntry('0.0.0.0/0').error, 'too_wide');
    assert.equal(parseEntry('2001::/8').error, 'too_wide');
    for (const bad of ['', 'campus', '300.1.1.1', '10.0.0.0/33', '10.0.0.0/8/1', '10.0.0.0/x']) assert.equal(parseEntry(bad).error, 'bad_address', bad);
    const settings = { get: () => ({ network: { allowlist: [{ address: '203.0.113.0/24' }, { address: '2001:db8::/48' }, { address: 'junk' }] } }) };
    const n = createNetwork({ settings });
    assert.ok(n.isListed('203.0.113.200'));
    assert.ok(n.isListed('::ffff:203.0.113.5'), 'IPv4 written as IPv6 still matches');
    assert.ok(n.isListed('2001:db8:0:1::9'));
    assert.ok(!n.isListed('203.0.114.1'));
    assert.ok(!n.isListed('unknown'));
  });

  // An object that cannot be turned into text or a number: String(x), `${x}` and Number(x) all throw.
  const poison = () => ({ toString: 1, valueOf: 1 });

  await check('network: odd saved values never crash the address check or the limits', async () => {
    assert.equal(parseEntry(poison()).error, 'bad_address');
    assert.equal(parseEntry(['10.0.0.1']).error, 'bad_address');
    assert.equal(normalizeIp(poison()), '');
    const odd = { network: { allowlist: [{ address: poison() }, null, { address: '203.0.113.0/24' }], listedLimits: { apiPerAddress: poison(), loginPerAddress: [poison()] } },
      security: { rateLimits: { api: { perAccount: true, perAddress: poison() }, uploads: { maxPerWindow: [poison()] }, downloads: { maxPerWindow: '50' } }, loginMaxAttempts: poison(), loginMaxAttemptsPerAddress: {} } };
    const n = createNetwork({ settings: { get: () => odd } });
    assert.ok(n.isListed('203.0.113.4'));
    assert.ok(!n.isListed(poison()));
    assert.equal(n.limits.apiPerAccount(), 300, 'true is not a limit of 1');
    assert.equal(n.limits.apiPerAddress('203.0.113.4'), 600);
    assert.equal(n.limits.uploads(), 60);
    assert.equal(n.limits.downloads(), 50, 'a number written as text still counts');
    assert.equal(n.limits.loginPerAccount(), 10);
    assert.equal(n.limits.loginPerAddress('203.0.113.4'), 100);
    assert.ok(createNetwork({ settings: { get: () => ({ network: { allowlist: poison() } }) } }).isListed('1.2.3.4') === false);
  });

  await check('network: behind a proxy, only the address the proxy added counts', async () => {
    const req = (fwd) => ({ headers: { 'x-forwarded-for': fwd }, socket: { remoteAddress: '::ffff:127.0.0.1' } });
    assert.equal(clientIp(req('203.0.113.9, 192.0.2.50'), true), '192.0.2.50', 'the first entry can be made up by the visitor');
    assert.equal(clientIp(req('192.0.2.50'), true), '192.0.2.50');
    assert.equal(clientIp(req('192.0.2.50'), false), '127.0.0.1', 'without trustProxy the header is ignored');
    assert.equal(clientIp(req('203.0.113.9, not-an-address'), true), '127.0.0.1', 'an entry that is not an address is not used');
  });

  await check('network: behind Cloudflare, CF-Connecting-IP counts only when it comes through this computer', async () => {
    const req = (headers, peer = '127.0.0.1') => ({ headers, socket: { remoteAddress: peer } });
    const cf = proxySettingsOf({ trustProxy: 'cloudflare' });
    // Cloudflare Tunnel → web server on this computer → Scholaryx: X-Forwarded-For ends with 127.0.0.1.
    const tunnel = { 'cf-connecting-ip': '198.51.100.23', 'x-forwarded-for': '203.0.113.1, 198.51.100.23, 127.0.0.1' };
    assert.equal(clientIp(req(tunnel), cf), '198.51.100.23');
    assert.equal(clientIp(req(tunnel), 'cloudflare'), '198.51.100.23');
    assert.equal(clientIp(req({ ...tunnel, 'cf-connecting-ip': '2001:db8::7' }, '::1'), cf), '2001:db8::7');
    assert.equal(clientIp(req(tunnel), true), '127.0.0.1', 'with plain true the last entry is the web server: why cloudflare exists');
    assert.equal(clientIp(req(tunnel, '192.0.2.99'), cf), '192.0.2.99', 'from another computer the header is not believed');
    assert.equal(clientIp(req({ 'cf-connecting-ip': 'nonsense', 'x-forwarded-for': '198.51.100.40' }), cf), '198.51.100.40', 'a broken header falls back to what the local web server added');
    assert.equal(clientIp(req({}), cf), '127.0.0.1');
    assert.equal(clientIp(req(tunnel), false), '127.0.0.1', 'off: no header is read');
    const trusted = proxySettingsOf({ trustProxy: 'cloudflare', trustedProxies: ['10.0.0.0/24'] });
    assert.equal(clientIp(req(tunnel, '10.0.0.5'), trusted), '198.51.100.23', 'a listed proxy is believed');
    assert.equal(clientIp(req(tunnel, '10.0.1.5'), trusted), '10.0.1.5');

    const hops = proxySettingsOf({ trustProxy: true, trustProxyHops: 2 });
    assert.equal(clientIp(req({ 'x-forwarded-for': '203.0.113.1, 198.51.100.23, 127.0.0.1' }), hops), '198.51.100.23', 'two proxies: the second entry from the end');
    assert.equal(clientIp(req({ 'x-forwarded-for': '198.51.100.23' }), hops), '198.51.100.23', 'fewer entries than proxies: the first');
    const onlyListed = proxySettingsOf({ trustProxy: true, trustedProxies: ['10.0.0.5'] });
    assert.equal(clientIp(req({ 'x-forwarded-for': '198.51.100.23' }, '192.0.2.8'), onlyListed), '192.0.2.8', 'with a list, other computers are not believed');
    assert.equal(clientIp(req({ 'x-forwarded-for': '198.51.100.23' }, '10.0.0.5'), onlyListed), '198.51.100.23');

    // The routes pass true; the server sets once what true means.
    try {
      useProxySettings({ trustProxy: 'cloudflare', trustedProxies: ['10.0.0.0/24'] });
      assert.equal(clientIp(req(tunnel), true), '198.51.100.23');
      assert.equal(clientIp(req(tunnel, '10.0.0.5'), 'cloudflare'), '198.51.100.23', 'the raw setting gets the listed proxies too');
      useProxySettings({ trustProxy: false });
      assert.equal(clientIp(req(tunnel), true), '198.51.100.23', 'turning it off is done by passing false, never by this');
      assert.equal(clientIp(req(tunnel), false), '127.0.0.1');
    } finally {
      useProxySettings({ trustProxy: true });
    }

    const serverWith = (env) => {
      const r = spawnSync(process.execPath, ['-e', 'const { app } = require("./server/lib/config").loadConfig(); process.stdout.write(JSON.stringify(app.server))'], {
        cwd: root, env: { ...process.env, SCX_PRIVATE_DIR: path.join(os.tmpdir(), 'scx-no-private'), SCX_TRUST_PROXY_HOPS: '', ...env }, encoding: 'utf8',
      });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    assert.equal(serverWith({ SCX_TRUST_PROXY: 'cloudflare' }).trustProxy, 'cloudflare');
    assert.equal(serverWith({ SCX_TRUST_PROXY: 'true', SCX_TRUST_PROXY_HOPS: '2' }).trustProxyHops, 2);
    assert.equal(serverWith({ SCX_TRUST_PROXY: 'yes' }).trustProxy, false, 'anything else is off');
  });

  await check('network: IPv6 addresses count per /64 in the limits, the allowlist keeps the exact address', async () => {
    assert.equal(limitKeyOf('2001:db8:1:2:a:b:c:d'), '2001:db8:1:2::/64');
    assert.equal(limitKeyOf('2001:DB8:1:2::9'), '2001:db8:1:2::/64');
    assert.equal(limitKeyOf('[2001:db8:0:0:1::1]'), '2001:db8:0:0::/64');
    assert.equal(limitKeyOf('64:ff9b::198.51.100.1'), '64:ff9b:0:0::/64');
    assert.equal(limitKeyOf('::ffff:198.51.100.7'), '198.51.100.7');
    assert.equal(limitKeyOf('unknown'), 'unknown');
    const limiter = createRateLimiter({ max: 3, windowMinutes: 1 });
    for (const a of ['2001:db8:1:2::1', '2001:db8:1:2::2', '2001:db8:1:2:ffff::3']) assert.equal(limiter.take(a), 0);
    assert.ok(limiter.take('2001:db8:1:2::4') > 0, 'a new address in the same /64 is over the limit');
    assert.equal(limiter.take('2001:db8:1:3::1'), 0, 'the next /64 is counted on its own');
    assert.equal(limiter.take('u-demo-student'), 0, 'other keys are not touched');
    const n = createNetwork({ settings: { get: () => ({ network: { allowlist: [{ address: '2001:db8:1:2::5' }] } }) } });
    assert.ok(n.isListed('2001:db8:1:2::5'));
    assert.ok(!n.isListed('2001:db8:1:2::6'), 'the allowlist is not widened to the /64');
  });

  const port = await testPort();
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-net-'));
  const privateDir = path.join(tmp, 'private');
  // Short account waits, so the checks can see them start and end.
  fs.mkdirSync(path.join(privateDir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(privateDir, 'config', 'app.json'), JSON.stringify({ security: { loginAccountLock: { maxFailures: 3, firstWaitMinutes: 0.03, maxWaitMinutes: 0.05 } } }));
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'),
      SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'),
      SCX_TWO_FACTOR_ROLES: '', SCX_TRUST_PROXY: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  // Each caller has its own cookie jar and its own address (sent as if by the proxy).
  function client(address) {
    const jar = new Map();
    return async function call(method, url, { body, fwd } = {}) {
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const res = await fetch(base + url, {
        method,
        redirect: 'manual',
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          'X-Forwarded-For': fwd || address,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      for (const line of res.headers.getSetCookie()) {
        const [pair] = line.split(';');
        const i = pair.indexOf('=');
        if (pair.slice(i + 1)) jar.set(pair.slice(0, i), pair.slice(i + 1));
        else jar.delete(pair.slice(0, i));
      }
      const type = res.headers.get('content-type') || '';
      return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
    };
  }
  const signedIn = async (address) => {
    const call = client(address);
    const r = await call('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'scholaryx-admin' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return call;
  };
  const form = (overrides = {}) => ({
    allowlist: [{ address: '203.0.113.0/24', note: 'Main campus' }],
    adminOnlyFromAllowlist: false,
    listedLimits: { apiPerAddress: 6000, loginPerAddress: 1000 },
    limits: { apiPerAccount: 300, apiPerAddress: 600, uploads: 60, downloads: 300, loginPerAccount: 10, loginPerAddress: 100 },
    password: 'scholaryx-admin',
    ...overrides,
  });

  try {
    await waitForServer(server, port, () => log);

    let home;
    await check('network: the back office shows your address and refuses a lock that would shut you out', async () => {
      home = await signedIn('198.51.100.7');
      const now = (await home('GET', '/api/admin/network')).data;
      assert.equal(now.yourAddress, '198.51.100.7');
      assert.equal(now.yourAddressListed, false);
      assert.equal(now.adminOnlyFromAllowlist, false);
      const r = await home('POST', '/api/admin/network', { body: form({ adminOnlyFromAllowlist: true }) });
      assert.equal(r.status, 400);
      assert.equal(r.data.fields['network.adminOnlyFromAllowlist'], 'would_lock_you_out');
      const bad = await home('POST', '/api/admin/network', { body: form({ allowlist: [{ address: '0.0.0.0/0' }, { address: 'campus' }], limits: { ...form().limits, uploads: 0 } }) });
      assert.equal(bad.data.fields['network.allowlist.0'], 'too_wide');
      assert.equal(bad.data.fields['network.allowlist.1'], 'bad_address');
      assert.equal(bad.data.fields['limits.uploads'], 'bad_limit');
      const low = await home('POST', '/api/admin/network', { body: form({ limits: { ...form().limits, apiPerAccount: 5, loginPerAccount: 1 }, listedLimits: { apiPerAddress: 2, loginPerAddress: 4 } }) });
      assert.equal(low.status, 400, 'limits so low the site cannot be used are refused');
      assert.deepEqual(low.data.fields, { 'limits.apiPerAccount': 'limit_too_low', 'limits.loginPerAccount': 'limit_too_low', 'network.listedLimits.apiPerAddress': 'limit_too_low', 'network.listedLimits.loginPerAddress': 'limit_too_low' });
      const unproven = await home('POST', '/api/admin/network', { body: { ...form(), password: undefined } });
      assert.equal(unproven.data.error, 'proof_needed', 'saving needs the password');
      const extra = await home('POST', '/api/admin/network', { body: form({ limits: { ...form().limits, windowMinutes: 1 } }) });
      assert.equal(extra.data.fields['limits.windowMinutes'], 'unknown_setting', 'a setting the form does not have is refused');
    });

    await check('network: odd values in the form get a 400 and nothing is saved', async () => {
      const before = (await home('GET', '/api/admin/network')).data;
      const limitKeys = Object.keys(form().limits);
      const listedKeys = Object.keys(form().listedLimits);
      const cases = [
        ['allowlist address object', form({ allowlist: [{ address: poison(), note: 'x' }] }), 'network.allowlist.0', 'bad_address'],
        ['allowlist address list', form({ allowlist: [{ address: ['203.0.113.7'] }] }), 'network.allowlist.0', 'bad_address'],
        ['allowlist note object', form({ allowlist: [{ address: '203.0.113.7', note: poison() }] }), 'network.allowlist.0', 'bad_address'],
        ['allowlist row text', form({ allowlist: ['203.0.113.7'] }), 'network.allowlist.0', 'bad_address'],
        ['allowlist not a list', form({ allowlist: poison() }), 'network.allowlist', 'bad_address'],
        ['lock switch text', form({ adminOnlyFromAllowlist: 'true' }), 'network.adminOnlyFromAllowlist', 'bad_format'],
        ['lock switch object', form({ adminOnlyFromAllowlist: poison() }), 'network.adminOnlyFromAllowlist', 'bad_format'],
      ];
      const oddValues = [['object', poison()], ['list', [poison()]], ['true', true], ['false', false], ['text', 'many'], ['list of a number', [300]], ['1e3', '1e3'], ['empty text', '']];
      for (const key of limitKeys) {
        for (const [name, v] of oddValues) cases.push([`limits.${key}=${name}`, form({ limits: { ...form().limits, [key]: v } }), `limits.${key}`, 'bad_limit']);
      }
      for (const key of listedKeys) {
        for (const [name, v] of oddValues) cases.push([`listedLimits.${key}=${name}`, form({ listedLimits: { ...form().listedLimits, [key]: v } }), `network.listedLimits.${key}`, 'bad_limit']);
      }
      for (const [name, body, field, code] of cases) {
        const r = await home('POST', '/api/admin/network', { body });
        assert.equal(r.status, 400, `${name}: ${JSON.stringify(r.data)}`);
        assert.equal(r.data.error, 'invalid_settings', name);
        assert.equal(r.data.fields[field], code, `${name}: ${JSON.stringify(r.data.fields)}`);
      }
      assert.deepEqual((await home('GET', '/api/admin/network')).data, before, 'nothing was saved');
      const typed = await home('POST', '/api/admin/network', { body: form({ limits: { ...form().limits, uploads: ' 75 ' } }) });
      assert.equal(typed.status, 200, JSON.stringify(typed.data));
      assert.equal(typed.data.limits.uploads, 75, 'a plain number written as text is still fine');
      assert.equal((await home('POST', '/api/admin/network', { body: form() })).status, 200);
    });

    await check('network: with the lock on, other addresses cannot use the back office (even pretending)', async () => {
      const list = [{ address: '203.0.113.0/24', note: 'Main campus' }, { address: '198.51.100.7', note: 'Registrar <b>' }];
      const r = await home('POST', '/api/admin/network', { body: form({ allowlist: list, adminOnlyFromAllowlist: true }) });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.yourAddressListed, true);
      assert.equal(r.data.allowlist[1].note, 'Registrar b', 'notes are plain text');
      const saved = JSON.parse(fs.readFileSync(path.join(privateDir, 'settings.json'), 'utf8'));
      assert.equal(saved.network.adminOnlyFromAllowlist, true, 'kept in the private settings');

      const away = await signedIn('192.0.2.50');
      const refused = await away('GET', '/api/admin/settings');
      assert.equal(refused.status, 403);
      assert.equal(refused.data.error, 'admin_address_not_allowed');
      assert.equal(refused.data.detail, '192.0.2.50', 'says which address it saw');
      // Putting an allowed address first does not help: only the proxy's entry counts.
      const spoof = await away('POST', '/api/admin/network', { body: form(), fwd: '198.51.100.7, 192.0.2.50' });
      assert.equal(spoof.status, 403);
      assert.equal((await away('GET', '/api/me')).status, 200, 'the rest of the system still works');
      assert.equal((await home('GET', '/api/admin/settings')).status, 200, 'the listed address still works');
      const audit = (await home('GET', '/api/admin/audit')).data;
      assert.ok(audit.entries.some((e) => e.action === 'access_denied' && e.ip === '192.0.2.50'), 'refusals are in the history');
      assert.ok(audit.entries.some((e) => e.action === 'network_saved' && e.fields.includes('adminOnlyFromAllowlist')));
      assert.ok(audit.integrity.ok);
    });

    await check('network: listed addresses get their own limits, and changes apply at once', async () => {
      const r = await home('POST', '/api/admin/network', {
        body: form({ allowlist: [{ address: '203.0.113.0/24' }, { address: '198.51.100.7' }], adminOnlyFromAllowlist: true, listedLimits: { apiPerAddress: 60, loginPerAddress: 1000 }, limits: { ...form().limits, apiPerAddress: 30, loginPerAddress: 5 } }),
      });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const statuses = async (address, n) => {
        const call = client(address);
        const out = [];
        for (let i = 0; i < n; i++) out.push((await call('GET', '/api/branding')).status);
        return out;
      };
      const outside = await statuses('192.0.2.60', 32);
      assert.ok(outside.slice(0, 30).every((s) => s === 200), JSON.stringify(outside));
      assert.equal(outside[30], 429, 'an address that is not listed stops at 30 (no restart needed)');
      assert.ok((await statuses('203.0.113.9', 40)).every((s) => s === 200), 'a campus address may make 60');

      const guess = client('192.0.2.70');
      const tries = [];
      for (let i = 0; i < 6; i++) tries.push((await guess('POST', '/api/auth/login', { body: { identifier: `nobody-${i}`, password: 'wrong-password-1' } })).status);
      assert.deepEqual(tries, [401, 401, 401, 401, 401, 429], 'wrong sign-ins per address follow the new limit');
    });

    await check('network: IPv6 visitors share a limit per /64 on a live server', async () => {
      const out = [];
      for (let i = 1; i <= 32; i++) out.push((await client(`2001:db8:77:1::${i}`)('GET', '/api/branding')).status);
      assert.ok(out.slice(0, 30).every((s) => s === 200), JSON.stringify(out));
      assert.equal(out[30], 429, 'every address of one /64 counts together');
      assert.equal((await client('2001:db8:77:2::1')('GET', '/api/branding')).status, 200, 'the next /64 does not');
    });

    await check('network: the lock covers everything an admin does, but not staff or students; the admin can sign out', async () => {
      const away = await signedIn('192.0.2.52');
      const calls = [['GET', '/api/site'], ['GET', '/api/site/faculties'], ['GET', '/api/site/messages'], ['GET', '/api/staff/summary'],
        ['POST', '/api/passkeys/register/options', {}], ['GET', '/api/home'], ['POST', '/api/me/password', { current: 'x', next: 'y' }]];
      for (const [method, url, body] of calls) {
        const r = await away(method, url, { body });
        assert.equal(r.status, 403, `${method} ${url}: ${JSON.stringify(r.data)}`);
        assert.equal(r.data.error, 'admin_address_not_allowed', url);
        assert.equal(r.data.detail, '192.0.2.52');
      }
      assert.equal((await away('GET', '/api/me')).status, 200, 'the page can still say who is signed in');
      assert.equal((await away('POST', '/api/auth/logout', { body: {} })).status, 200, 'signing out works');
      assert.equal((await away('GET', '/api/me')).status, 401, 'and really signs out');
      assert.equal((await home('GET', '/api/site')).status, 200, 'from a listed address it all works');

      const staff = client('192.0.2.53');
      assert.equal((await staff('POST', '/api/auth/login', { body: { identifier: 'staff-001', password: 'scholaryx-staff' } })).status, 200);
      assert.equal((await staff('GET', '/api/staff/summary')).status, 200, 'staff work from anywhere');
      assert.equal((await staff('GET', '/api/site')).status, 200, 'staff edit the university pages from anywhere');
      const student = client('192.0.2.54');
      assert.equal((await student('POST', '/api/auth/login', { body: { identifier: '64000001', password: 'scholaryx-demo' } })).status, 200);
      assert.equal((await student('GET', '/api/home')).status, 200, 'students are not affected');
      assert.notEqual((await student('POST', '/api/passkeys/register/options', { body: {} })).status, 403);
    });

    await check('network: many wrong passwords for one account from many addresses make it wait; known addresses still get in', async () => {
      const login = (address, identifier, password) => client(address)('POST', '/api/auth/login', { body: { identifier, password } });
      assert.equal((await login('198.51.100.80', 'teacher-001', 'scholaryx-teacher')).status, 200, 'the teacher signs in from home');
      const tries = [];
      for (let i = 1; i <= 3; i++) tries.push(await login(`192.0.2.${100 + i}`, 'teacher-001', `guess-${i}`));
      assert.deepEqual(tries.map((r) => r.status), [401, 401, 429], 'the third wrong password, from a third address, starts the wait');
      const wait = Number(tries[2].headers.get('retry-after'));
      assert.ok(wait >= 1 && wait <= 2, `says how long (${wait} s)`);
      const stranger = await login('192.0.2.120', 'teacher-001', 'scholaryx-teacher');
      assert.equal(stranger.status, 429, 'a new address waits even with the right password (and learns nothing)');
      assert.equal(stranger.data.error, 'too_many_attempts');
      assert.ok(Number(stranger.headers.get('retry-after')) >= 1);
      assert.equal((await login('198.51.100.80', 'teacher-001', 'scholaryx-teacher')).status, 200, 'the address the teacher used before still works');

      // A name that is not an account waits the same way, so the wait does not tell which names exist.
      const ghost = [];
      for (let i = 1; i <= 3; i++) ghost.push((await login(`192.0.2.${130 + i}`, 'nobody-at-all', 'guess')).status);
      assert.deepEqual(ghost, [401, 401, 429]);

      await new Promise((r) => setTimeout(r, 2000));
      assert.equal((await login('192.0.2.121', 'teacher-001', 'scholaryx-teacher')).status, 200, 'after the wait any address may sign in again');

      // IPv6: one /64 is one address for the wrong-sign-in limit (5 per address here), whatever names it tries.
      const v6 = [];
      for (let i = 1; i <= 6; i++) v6.push((await login(`2001:db8:99:1::${i}`, `nobody-v6-${i}`, 'guess')).status);
      assert.deepEqual(v6, [401, 401, 401, 401, 401, 429], 'a /64 cannot get around the limits by changing address');

      const locked = (await home('GET', '/api/admin/audit/search?action=login_account_locked')).data.entries;
      assert.ok(locked.some((e) => e.name === 'teacher-001' && e.ip === '192.0.2.103'), 'the wait is in the change history, with the exact address');
    });

    await check('network: turning the lock off opens the back office again', async () => {
      const r = await home('POST', '/api/admin/network', { body: form() });
      assert.equal(r.status, 200);
      const away = await signedIn('192.0.2.51');
      assert.equal((await away('GET', '/api/admin/settings')).status, 200);
    });
  } finally {
    server.kill();
    if (/Error|error:/.test(log) && !/\[uploads\]/.test(log)) console.log(log.slice(-1500));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { networkChecks };
