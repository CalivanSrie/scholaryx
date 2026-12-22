'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const filesIn = (dir, ext) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  const full = path.join(dir, d.name);
  if (d.isDirectory()) return filesIn(full, ext);
  return d.name.endsWith(ext) ? [full] : [];
});

const listen = (handler) => new Promise((resolve) => {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1', () => resolve(server));
});
const shut = (server) => new Promise((resolve) => {
  server.closeAllConnections();
  server.close(() => resolve());
});

async function hardeningWebChecks({ check, root }) {
  const oidc = require('../../server/lib/oidc');

  await check('web V1.3.6: the university sign-in never reads a private, link-local or cloud metadata address, also through a name that points there', async () => {
    for (const issuer of ['https://169.254.169.254', 'https://10.0.0.5', 'https://192.168.1.10:8443', 'https://[fd00::1]', 'https://100.64.0.1']) {
      const started = Date.now();
      await assert.rejects(oidc.discover(issuer, { fresh: true }), (err) => err.code === 'bad_url', issuer);
      assert.ok(Date.now() - started < 2000, `${issuer} is refused before any connection`);
    }
    for (const address of ['10.0.0.5', '169.254.169.254', '127.0.0.1', '::1', '::ffff:10.0.0.5']) {
      const resolve = async () => [{ address, family: address.includes(':') ? 6 : 4 }];
      await assert.rejects(oidc.fetchJson('https://idp.example.org/.well-known/openid-configuration', { resolve }), (err) => err.code === 'bad_url', address);
    }
    const mixed = async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.1.2.3', family: 4 }];
    await assert.rejects(oidc.fetchJson('https://idp.example.org/keys', { resolve: mixed }), (err) => err.code === 'bad_url', 'one private answer among public ones is enough to refuse');
  });

  await check('web V1.3.6: this computer answers only on a site that is not live, an address the operator lists is allowed, and a redirect is never followed', async () => {
    let answer = (req, res) => res.end('{}');
    const server = await listen((req, res) => answer(req, res));
    const at = `http://127.0.0.1:${server.address().port}`;
    const before = process.env.SCX_SSO_PRIVATE_HOSTS;
    try {
      answer = (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      };
      assert.deepEqual(await oidc.fetchJson(`${at}/x`, { local: true }), { ok: true });
      await assert.rejects(oidc.fetchJson(`${at}/x`, { local: false }), (err) => err.code === 'bad_url', 'a live site does not read this computer');
      process.env.SCX_SSO_PRIVATE_HOSTS = 'idp.campus.example, 127.0.0.1';
      assert.deepEqual(await oidc.fetchJson(`${at}/x`, { local: false }), { ok: true }, 'listed by the operator');
      delete process.env.SCX_SSO_PRIVATE_HOSTS;
      answer = (req, res) => {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
      };
      await assert.rejects(oidc.fetchJson(`${at}/x`, { local: true }), (err) => err.code === 'unreachable' && /redirect/.test(err.message));
      answer = (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(`{"pad":"${'x'.repeat(1_100_000)}"}`);
      };
      await assert.rejects(oidc.fetchJson(`${at}/x`, { local: true }), (err) => err.code === 'bad_response');
    } finally {
      if (before === undefined) delete process.env.SCX_SSO_PRIVATE_HOSTS;
      else process.env.SCX_SSO_PRIVATE_HOSTS = before;
      await shut(server);
    }
  });

  await check('web V3.2.2: page scripts write text only, never markup or code built from text', () => {
    const sinks = /\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write|\beval\(|new Function\(|setTimeout\(\s*['"`]|setInterval\(\s*['"`]|\.srcdoc\b|createContextualFragment|DOMParser/;
    const found = filesIn(path.join(root, 'public', 'js'), '.js').filter((f) => sinks.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f));
    assert.deepEqual(found, []);
  });

  await check('web V3.4.3 and V3.6.1: app pages run only this site\'s own script files, with no inline code, handlers or javascript: links', () => {
    for (const f of filesIn(path.join(root, 'views'), '.html')) {
      const html = fs.readFileSync(f, 'utf8');
      const name = path.relative(root, f);
      for (const tag of html.match(/<script\b[^>]*>/gi) || []) assert.match(tag, /\bsrc="\/[^/]/, `${name}: ${tag}`);
      assert.doesNotMatch(html, /<script\b[^>]*>[^<\s]/i, `${name}: inline script`);
      assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${name}: inline handler`);
      assert.doesNotMatch(html, /javascript:/i, `${name}: javascript: link`);
      for (const link of html.match(/<link\b[^>]*rel="stylesheet"[^>]*>/gi) || []) assert.match(link, /href="(\/[^/]|https:\/\/fonts\.googleapis\.com\/)/, `${name}: ${link}`);
    }
  });

  const { startServer } = require('./bug-hunt-a');
  const s = await startServer(root);
  try {
    await s.as('admin', 'scholaryx-admin');
    const on = await s.call('POST', '/api/admin/features', { changes: { sso: true, activities: true }, password: 'scholaryx-admin' });
    assert.equal(on.status, 200, JSON.stringify(on.data));
    await check('web V1.3.6: the back-office "test the connection" refuses a cloud metadata address at once and says why', async () => {
      await s.as('admin', 'scholaryx-admin');
      const started = Date.now();
      const r = await s.call('POST', '/api/admin/sso/test', { provider: 'other', issuer: 'https://169.254.169.254' });
      assert.equal(r.status, 400);
      assert.equal(r.data.error, 'sso_test_failed');
      assert.match(r.data.detail, /^Not an allowed address/);
      assert.ok(Date.now() - started < 3000, 'no connection is tried');
    });

    await check('web V3.4.3: every page and answer has a policy with base-uri none and object-src none and no inline scripts', async () => {
      for (const p of ['/', '/login', '/edu/', '/news', '/api/branding', '/nope']) {
        const csp = (await s.call('GET', p)).headers.get('content-security-policy') || '';
        assert.match(csp, /(^|; )base-uri 'none'(;|$)/, p);
        assert.match(csp, /(^|; )object-src 'none'(;|$)/, p);
        assert.match(csp, /(^|; )frame-ancestors 'none'(;|$)/, p);
        assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/, p);
      }
    });

    await check('web V3.5.8: API answers, errors included, may be read only by this site, while public pages and pictures stay shareable', async () => {
      for (const p of ['/api/me', '/api/branding', '/api/nope']) {
        assert.equal((await s.call('GET', p)).headers.get('cross-origin-resource-policy'), 'same-origin', p);
      }
      assert.equal((await s.call('GET', '/edu/')).headers.get('cross-origin-resource-policy'), null);
      assert.equal((await s.call('GET', '/assets/logo.svg')).headers.get('cross-origin-resource-policy'), null);
    });

    await check('web: a method a page or API address does not take is answered 405 with the methods it does take', async () => {
      const del = await s.call('DELETE', '/api/branding');
      assert.equal(del.status, 405);
      assert.equal(del.headers.get('allow'), 'GET');
      const put = await s.call('PUT', '/api/auth/login', {});
      assert.equal(put.status, 405);
      assert.equal(put.headers.get('allow'), 'POST');
      const page = await s.call('PUT', '/login', {});
      assert.equal(page.status, 405);
      assert.equal(page.headers.get('allow'), 'GET, HEAD');
      assert.equal((await s.call('GET', '/api/nope')).headers.get('allow'), null);
    });

    await check('web: the activity office page may use the camera to scan QR codes, every other page may not', async () => {
      await s.as('admin', 'scholaryx-admin');
      const role = await s.call('POST', '/api/admin/roles', { id: 'zgate', name: { en: 'Gate', th: 'ประตู' }, permissions: ['activities.checkin'], password: 'scholaryx-admin' });
      assert.equal(role.status, 201, JSON.stringify(role.data));
      const staff = (await s.call('GET', '/api/admin/users?q=staff-001')).data.users[0];
      const roles = [...staff.roles, { roleId: 'zgate', scopeUnitId: staff.roles[0].scopeUnitId }];
      assert.equal((await s.call('POST', `/api/admin/users/${staff.id}/roles`, { orgUnitId: staff.orgUnitId, roles, password: 'scholaryx-admin' })).status, 200);
      await s.as('staff-001', 'scholaryx-staff');
      const office = await s.call('GET', '/activities-office');
      assert.equal(office.status, 200);
      assert.equal(office.headers.get('permissions-policy'), 'camera=(self), microphone=(), geolocation=(), payment=()');
      for (const p of ['/staff', '/profile', '/login', '/', '/api/me']) {
        const policy = (await s.call('GET', p)).headers.get('permissions-policy');
        assert.equal(policy, 'camera=(), microphone=(), geolocation=(), payment=()', p);
      }
    });
  } finally {
    s.stop();
  }
}

module.exports = { hardeningWebChecks };
