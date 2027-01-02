// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const { onSite } = require('./sign-in-rules');
const { startAdmissionsServer } = require('./admissions-fixture');
const { listRoutes } = require('./fuzz-routes');
const { makeWebp } = require('../lib/test-files');
const { validate } = require('../../server/api/admin');
const { liveProblems } = require('../../server/lib/live-guard');
const { checkReadiness } = require('../../server/lib/readiness');

const ORIGINS = { system: 'http://localhost', website: 'http://127.0.0.1', apply: 'http://[::1]' };
const at = (area, more = {}) => ({ 'X-Forwarded-Host': new URL(ORIGINS[area]).host, 'X-Forwarded-Proto': 'http', Origin: ORIGINS[area], ...more });
const SPLIT = { SCX_TRUST_PROXY: 'true', SCX_PUBLIC_URL: ORIGINS.system, SCX_WEBSITE_URL: ORIGINS.website, SCX_APPLY_URL: ORIGINS.apply };
const LIVE = { system: 'https://docs.example.edu', website: 'https://www.example.edu', apply: 'https://apply.example.edu' };

async function ownHostChecks({ check, root }) {
  await check('own hosts asvs3 3.5.4: an address that cannot keep the parts apart is refused with the reason, and a good one is used', () => {
    const { areasOf } = require('../../server/lib/own-hosts');
    const codes = (website, apply, publicUrl = LIVE.system) => areasOf({ website, apply }, publicUrl).problems.map((p) => `${p.env} ${p.code}`);
    assert.deepEqual(codes(LIVE.website, LIVE.apply), []);
    assert.deepEqual([...areasOf({ website: `${LIVE.website}/edu/`, apply: LIVE.apply }, LIVE.system).on], [['website', LIVE.website], ['apply', LIVE.apply]]);
    assert.deepEqual(codes('www.example.edu'), ['SCX_WEBSITE_URL bad_url']);
    assert.deepEqual(codes('http://www.example.edu'), ['SCX_WEBSITE_URL bad_url']);
    assert.deepEqual(codes(LIVE.website, undefined, ''), ['SCX_WEBSITE_URL no_public']);
    assert.deepEqual(codes(LIVE.website, undefined, ORIGINS.system), ['SCX_WEBSITE_URL other_protocol']);
    assert.deepEqual(codes(`${LIVE.system}:8443`), ['SCX_WEBSITE_URL same_host'], 'cookies do not tell ports apart');
    assert.deepEqual(codes(LIVE.website, LIVE.website), ['SCX_APPLY_URL same_host']);
    const settings = { get: () => ({ site: { publicUrl: LIVE.system } }) };
    const app = (ownHosts) => ({ server: { host: '127.0.0.1' }, ownHosts });
    assert.deepEqual(liveProblems({ env: {}, app: app({ website: LIVE.website }), settings }).refuse, []);
    assert.match(liveProblems({ env: {}, app: app({ website: LIVE.system }), settings }).refuse.join(), /SCX_WEBSITE_URL must have a host name of its own/);
  });

  await check('own hosts asvs3 3.5.4: the site address cannot be changed to one that puts the parts together again, and the readiness page tells which state it is', () => {
    const ownHosts = { website: LIVE.website };
    const current = { site: { publicUrl: LIVE.system } };
    const said = (publicUrl, hosts = ownHosts) => validate({ site: { publicUrl } }, { hasSecret: false, current, ownHosts: hosts }).errors['site.publicUrl'];
    assert.equal(said(LIVE.website), 'own_host');
    assert.equal(said(''), 'own_host');
    assert.equal(said('https://portal.example.edu'), undefined);
    assert.equal(said('', {}), undefined);
    const state = (hosts) => checkReadiness({
      config: { root, app: { server: { trustProxy: true, host: '127.0.0.1' }, ownHosts: hosts }, database: {} }, settings: { get: () => current }, env: {}, paths: { privateDir: root, uploads: root }, look: () => [],
    }).filter((x) => x.id === 'hosts' || x.code === 'settings_unsafe').map((x) => `${x.state} ${x.code} ${x.data.names || x.data.name || ''}`.trim());
    assert.deepEqual(state({}), ['confirm hosts_shared SCX_WEBSITE_URL, SCX_APPLY_URL']);
    assert.deepEqual(state({ website: LIVE.website }), ['confirm hosts_shared SCX_APPLY_URL']);
    assert.deepEqual(state({ website: LIVE.website, apply: LIVE.apply }), ['ok hosts_own']);
    assert.deepEqual(state({ website: LIVE.system }), ['fix hosts_wrong SCX_WEBSITE_URL']);
  });

  await check('own hosts asvs3 3.5.4: every call of the API belongs to one part, and only the contact forms and the applications are outside the system', () => {
    const { ownerOf } = require('../../server/lib/own-hosts');
    const outside = {};
    for (const { key } of listRoutes(root)) {
      const [method, pattern] = key.split(' ');
      const owner = ownerOf(method, pattern, {});
      if (owner !== 'system') (outside[owner] = outside[owner] || []).push(key);
    }
    assert.deepEqual(outside.website, ['POST /api/messages/:kind']);
    assert.deepEqual(outside.shared.sort(), ['GET /api/branding', 'GET /api/landing', 'GET /api/landing/banner/:lang']);
    assert.ok(outside.apply.length > 10 && outside.apply.every((key) => / \/api\/apply\//.test(key)));
    assert.equal(ownerOf('GET', '/api/applyx'), 'system');
    assert.equal(ownerOf('GET', '/edux', { folder: 'edu' }), 'shared');
  });

  const site = await startAdmissionsServer(root, { env: SPLIT });
  const { call, signIn } = site;
  const get = (area, url, more) => call('GET', url, { headers: at(area, { Accept: 'text/html', ...more }) });
  const to = async (area, url, more) => {
    const r = await get(area, url, more);
    return r.status === 302 ? r.headers.get('location') : r.status;
  };
  try {
    await check('own hosts asvs3 3.5.4: each part answers at its own host only, and a page asked at another one leads to where it lives', async () => {
      assert.ok(!site.log().includes('[config] SCX_'), site.log());
      for (const page of ['/', '/news', '/programs', '/contact', '/sitemap', '/edu/']) {
        assert.equal(await to('website', page), 200, `website ${page}`);
        assert.equal(await to('system', page), `${ORIGINS.website}${page}`, `system ${page}`);
        if (page !== '/') assert.equal(await to('apply', page), `${ORIGINS.website}${page}`, `apply ${page}`);
      }
      assert.equal(await to('apply', '/'), '/apply');
      assert.equal(await to('apply', '/apply'), 200);
      assert.equal(await to('website', '/apply/me?x=1'), `${ORIGINS.apply}/apply/me?x=1`);
      assert.equal(await to('system', '/apply'), `${ORIGINS.apply}/apply`);
      assert.equal(await to('system', '/login'), 200);
      for (const area of ['website', 'apply']) {
        for (const page of ['/login', '/console', '/reset', '/verify', '/privacy-notice']) assert.equal(await to(area, page), `${ORIGINS.system}${page}`, `${area} ${page}`);
        assert.equal(await to(area, '/nothing-here'), 404);
        assert.equal(await to(area, '/css/base/tokens.css'), 200);
        assert.equal(await to(area, '/.well-known/assetlinks.json'), `${ORIGINS.system}/.well-known/assetlinks.json`);
      }
      assert.equal(await to('website', '/login', { Cookie: 'scx_lang=th' }), `${ORIGINS.system}/login?lang=th`, 'the language goes along: a cookie stays at its host');
      assert.equal(await to('website', '/login?next=%2Fhub', { Cookie: 'scx_lang=en' }), `${ORIGINS.system}/login?next=%2Fhub&lang=en`);
      const html = (await get('website', '/edu/')).data;
      assert.ok(html.includes(`<link rel="canonical" href="${ORIGINS.website}/edu/`), 'search engines get the address of the website');
    });

    await check('own hosts asvs3 3.5.4: nobody can sign in, and no call of the system is answered, at the host of a public page', async () => {
      assert.equal((await signIn('admin')).status, 200);
      assert.equal((await call('GET', '/api/me', { as: 'admin', headers: at('system') })).status, 200);
      for (const area of ['website', 'apply']) {
        assert.equal((await call('GET', '/api/me', { as: 'admin', headers: at(area) })).status, 404, `${area}: not even with the cookie`);
        assert.equal((await call('GET', '/api/admin/users', { as: 'admin', headers: at(area) })).status, 404);
        const r = await call('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'scholaryx-admin' }, headers: at(area) });
        assert.deepEqual([r.status, r.headers.getSetCookie()], [404, []], area);
        assert.equal((await call('GET', '/api/branding', { headers: at(area) })).status, 200);
      }
      assert.equal((await call('GET', '/api/apply/me', { headers: at('apply') })).status, 200);
      assert.equal((await call('GET', '/api/apply/me', { headers: at('website') })).status, 404);
      assert.equal((await call('GET', '/api/apply/me', { headers: at('system') })).status, 404);
    });

    await check('own hosts asvs3 3.5.4: a public page cannot write to the system or read from it, and its own forms still work', async () => {
      const write = (area, origin, url = '/api/auth/logout', body = {}) => call('POST', url, { as: 'admin', body, headers: at(area, { Origin: origin }) });
      for (const from of [ORIGINS.website, ORIGINS.apply]) assert.deepEqual((await write('system', from)).data, { error: 'bad_origin' }, from);
      assert.equal((await call('GET', '/api/me', { as: 'admin', headers: at('system', { 'Sec-Fetch-Site': 'same-site' }) })).data.error, 'bad_origin', 'a sister host is not this site');
      assert.equal((await call('GET', '/api/me', { as: 'admin', headers: at('system', { 'Sec-Fetch-Site': 'same-origin' }) })).status, 200);
      const sent = await write('website', ORIGINS.website, '/api/messages/contact');
      assert.equal(sent.status, 400);
      assert.notEqual(sent.data.error, 'bad_origin');
      assert.equal((await write('website', ORIGINS.system, '/api/messages/contact')).data.error, 'bad_origin');
      assert.equal((await write('system', ORIGINS.system, '/api/messages/contact')).status, 404);
      const form = (area) => fetch(`${site.base}/contact`, { method: 'POST', redirect: 'manual', headers: at(area, { 'Content-Type': 'application/x-www-form-urlencoded' }), body: 'name=x' });
      assert.equal((await form('website')).status, 400, 'the form page again with what to fix');
      assert.equal((await form('system')).status, 404);
    });

    await check('own hosts asvs3 3.5.4: the files for search engines list only what is at that host', async () => {
      const map = async (area) => [...(await get(area, '/sitemap.xml')).data.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
      const lists = { website: await map('website'), system: await map('system'), apply: await map('apply') };
      for (const [area, list] of Object.entries(lists)) assert.ok(list.every((u) => u.startsWith(`${ORIGINS[area]}/`)), `${area}: ${list}`);
      assert.ok(lists.website.includes(`${ORIGINS.website}/edu/`) && !lists.website.some((u) => /\/(?:login|verify|apply)/.test(u)));
      assert.ok(lists.system.includes(`${ORIGINS.system}/login`) && !lists.system.some((u) => /\/(?:edu|news|apply)/.test(u)));
      assert.ok(!lists.apply.some((u) => /\/(?:edu|news|login)/.test(u)));
      const robots = (await get('system', '/robots.txt')).data;
      assert.ok(!robots.includes('Allow: /edu/') && robots.includes(`Sitemap: ${ORIGINS.system}/sitemap.xml`));
    });

    await check('own hosts asvs3 3.5.4: every picture, style and script of the public pages is answered at the host of the page, also the banner of the front page', async () => {
      const cookie = (await signIn('admin')).headers.getSetCookie().map((l) => l.split(';')[0]).join('; ');
      const sent = await fetch(`${site.base}/api/admin/landing/banner/th`, {
        method: 'POST', body: await makeWebp(80, 40), headers: at('system', { Cookie: cookie, 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'b.webp' }),
      });
      assert.equal(sent.status, 200, await sent.text());
      const seen = new Map();
      for (const [area, page] of [['website', '/?lang=th'], ['website', '/edu/'], ['website', '/news'], ['website', '/programs'], ['website', '/contact'], ['website', '/sitemap'], ['apply', '/apply']]) {
        const html = (await get(area, page)).data;
        const parts = [...html.matchAll(/<(?:img|script|source|video|link|use)\b[^>]*?\s(?:src|href|poster)="([^"#]+)/g), ...html.matchAll(/property="og:image" content="([^"]+)"/g)].map((m) => m[1].replaceAll('&amp;', '&')).filter((u) => !/^(?:data:|https?:\/\/(?!127\.0\.0\.1))/.test(u) && !/rel="(?:canonical|alternate)"[^>]*href="$/.test(html.slice(0, html.indexOf(`"${u}"`) + 1).slice(-120)));
        assert.ok(parts.length > 5, `${area} ${page}`);
        for (const u of parts) seen.set(`${area} ${u.replace(ORIGINS.website, '')}`, page);
      }
      assert.ok([...seen.keys()].some((k) => k.startsWith('website /api/landing/banner/th?v=')), [...seen.keys()].join(' '));
      const missing = [];
      for (const [key, page] of seen) {
        const [area, url] = key.split(' ');
        const r = await call('GET', url, { headers: at(area) });
        if (r.status !== 200) missing.push(`${key} ${r.status} on ${page}`);
      }
      assert.deepEqual(missing, []);
    });

    await check('own hosts asvs3 3.5.4: a page that is not published yet is shown to its editor at the system, where the editor is signed in', async () => {
      const saved = await call('POST', '/api/site/pages', {
        as: 'admin', headers: at('system'), body: { slug: 'index', title: { th: 'หน้าแรก', en: 'Home' }, published: false, blocks: [{ type: 'text', title: { th: 'ร่าง', en: 'Draft' }, text: { th: 'ร่าง', en: 'Draft' } }] },
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
      assert.equal(await to('website', '/edu/'), 404);
      assert.equal(await to('system', '/edu/'), `${ORIGINS.website}/edu/`);
      const seen = await call('GET', '/edu/', { as: 'admin', headers: at('system', { Accept: 'text/html' }) });
      assert.equal(seen.status, 200);
    });
  } finally {
    await site.stop();
  }

  await check('own hosts asvs3 3.5.4: on a live site every host goes to its own https address, and the cookies of the system stay there', () => onSite(root, {
    live: true, env: { SCX_TRUST_PROXY: 'true', SCX_PUBLIC_URL: LIVE.system, SCX_WEBSITE_URL: LIVE.website },
  }, async (s) => {
    const from = (area, proto = 'https') => ({ 'X-Forwarded-Host': new URL(LIVE[area]).host, 'X-Forwarded-Proto': proto, Accept: 'text/html' });
    const b = s.browser();
    for (const area of ['website', 'system']) {
      const r = await b.call('GET', '/login?x=1', { headers: from(area, 'http') });
      assert.deepEqual([r.status, r.headers.get('location')], [308, `${LIVE[area]}/login?x=1`], area);
    }
    assert.equal((await b.call('GET', '/login', { headers: from('website') })).headers.get('location'), `${LIVE.system}/login`);
    const student = s.browser({ headers: from('system') });
    assert.equal((await student.signIn('student')).status, 200);
    assert.ok([...student.jar.keys()].filter((name) => name.includes('sid')).every((name) => name.startsWith('__Host-')) && student.lines.every((line) => !/domain=/i.test(line)));
    assert.equal((await student.call('GET', '/api/home')).status, 200);
    assert.equal((await student.call('GET', '/apply', { headers: from('website') })).headers.get('location'), `${LIVE.system}/apply`, 'admissions without a host of its own stay with the system');
  }));

  await check('own hosts asvs3 3.5.4: as installed everything stays at one address', () => onSite(root, {}, async (s) => {
    const b = s.browser();
    for (const page of ['/', '/edu/', '/login', '/contact']) assert.equal((await b.call('GET', page, { headers: { Accept: 'text/html' } })).status, 200, page);
    const b2 = s.browser({ headers: { 'Sec-Fetch-Site': 'same-site' } });
    await b2.signIn('student');
    assert.equal((await b2.call('GET', '/api/me')).status, 200);
  }));
}

module.exports = { ownHostChecks };
