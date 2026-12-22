'use strict';

/**
 * Error pages: a person's browser gets a page in their language (never indexed); the API and files keep
 * getting JSON; the ready-made 502/503/504 pages for the reverse proxy need no other file.
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

async function errorPageChecks({ check, call, signOut, root }) {
  const html = { Accept: 'text/html,application/xhtml+xml' };

  await check('error pages: browsers get a page in their language, the API keeps JSON', async () => {
    signOut();
    const th = await call('GET', '/no-such-page?lang=th', { headers: html });
    assert.equal(th.status, 404);
    assert.match(th.headers.get('content-type'), /text\/html/);
    assert.match(th.data, /<meta name="robots" content="noindex">/);
    assert.match(th.data, /<header class="st-head">/, 'shown inside the university pages header and footer');
    assert.match(th.data, /<h1 class="st-article__title" id="st-error-title">ไม่พบหน้านี้<\/h1>/);
    assert.match(th.data, /<a class="btn btn--primary btn--lg" href="\/edu\/">กลับหน้าแรก<\/a>/, '"home" is the university home page');
    assert.match(th.data, /<form class="st-search st-search--light" action="\/edu\/search"/, 'a search box to find the page');
    assert.match(th.data, /<ul class="st-error__latest"><li><a href="\/edu\/[a-z0-9-]+">/, 'the latest posts to try');
    const en = await call('GET', '/no-such-page?lang=en', { headers: html });
    assert.match(en.data, /<html lang="en"/);
    assert.match(en.data, /Page not found/);
    const api = await call('GET', '/api/no-such', { headers: html });
    assert.equal(api.data.error, 'not_found', 'API answers JSON even to a browser');
    const asset = await call('GET', '/css/no-such.css');
    assert.equal(asset.data.error, 'not_found', 'files and scripts get JSON');
  });

  await check('error pages: wrong method and missing post show their own words', async () => {
    signOut();
    const post = await call('POST', '/login', { headers: { ...html, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'identifier=x' });
    assert.equal(post.status, 405);
    assert.match(post.data, /เปิดหน้านี้ด้วยวิธีนี้ไม่ได้|cannot be opened this way/);
    const post2 = await call('GET', '/edu/no-such-post', { headers: html });
    assert.equal(post2.status, 404);
    assert.match(post2.data, /class="st-error__code"/);
    assert.doesNotMatch(post2.data, /<script/, 'error pages need no JavaScript');
  });

  await check('error pages: the reverse proxy pages are self-contained', async () => {
    for (const code of [502, 503, 504]) {
      const text = fs.readFileSync(path.join(root, 'public', 'errors', `${code}.html`), 'utf8');
      assert.match(text, /<style>/, `${code} has its styles inside`);
      assert.doesNotMatch(text, /<link [^>]*stylesheet|<script [^>]*src|src="\//, `${code} needs no other file`);
      assert.match(text, /lang="en"/, `${code} is in both languages`);
    }
  });

  await check('credit: the copyright years run from 2026 to this year, worked out when the page or mail is made', async () => {
    const credit = require('../../server/lib/credit');
    assert.equal(credit.FIRST_YEAR, 2026);
    assert.equal(credit.creditYears(new Date(2026, 11, 31)), '2026');
    assert.equal(credit.creditYears(new Date(2027, 0, 1)), '2026–2027');
    assert.equal(credit.creditYears(new Date(2029, 5, 1)), '2026–2029');
    assert.equal(credit.creditYears(new Date(2020, 0, 1)), '2026', 'a clock set in the past never shows a year before the first');
    assert.equal(credit.creditText(new Date(2029, 5, 1)), '© 2026–2029 Scholaryx · Powered by ArkadianHaus');
    assert.equal(credit.creditHtml(new Date(2029, 5, 1)), '© 2026–2029 Scholaryx · Powered by <strong>ArkadianHaus</strong>');
    assert.equal(credit.withCreditYears(`<p>${credit.CREDIT_HTML}</p>`, new Date(2028, 1, 1)), '<p>© 2026–2028 Scholaryx · Powered by <strong>ArkadianHaus</strong></p>');
    const client = await import(pathToFileURL(path.join(root, 'public', 'js', 'core', 'credit.js')).href);
    assert.equal(client.FIRST_YEAR, credit.FIRST_YEAR, 'the browser and the server start from the same year');
    for (const y of [2026, 2027, 2031]) assert.equal(client.creditYears(new Date(y, 3, 1)), credit.creditYears(new Date(y, 3, 1)));
    for (const code of [502, 503, 504]) {
      const text = fs.readFileSync(path.join(root, 'public', 'errors', `${code}.html`), 'utf8');
      assert.match(text, /<footer>© <span id="scx-years">2026<\/span> Scholaryx · Powered by <strong>ArkadianHaus<\/strong><\/footer>/, `${code} credit`);
      const script = text.match(/<script>([^<]*)<\/script>/)[1];
      for (const [year, shown] of [[2026, '2026'], [2030, '2026–2030']]) {
        const span = { textContent: '2026' };
        const RealDate = class extends Date { constructor() { super(year, 6, 1); } };
        vm.runInNewContext(script, { Date: RealDate, document: { getElementById: (id) => (id === 'scx-years' ? span : null) } });
        assert.equal(span.textContent, shown, `${code} in ${year}`);
      }
    }
  });

  await check('credit: sign-in screens and error pages show the copyright years', async () => {
    signOut();
    const { creditHtml } = require('../../server/lib/credit');
    const loginPage = await call('GET', '/login', { headers: html });
    assert.ok(String(loginPage.data).includes(`<p class="auth__powered">${creditHtml()}</p>`), 'sign-in screen');
    const missing = await call('GET', '/no-such-page?lang=en', { headers: html });
    assert.ok(String(missing.data).includes(creditHtml()), 'error page');
  });
}

module.exports = { errorPageChecks };
