// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const tag = (html, name) => (new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`).exec(html) || [])[1];

async function shareCardChecks({ check, root }) {
  const page = require(path.join(root, 'server', 'lib', 'landing-page'));
  const { publicView } = require(path.join(root, 'server', 'lib', 'landing'));
  const dict = page.createDictionaries(path.join(root, 'public'));
  const front = (over = {}, lang = 'en') => page.renderLanding({
    view: publicView({}), branding: {}, lang, dict: dict(lang), origin: 'https://demo.example', defaultLang: 'en', langs: ['en', 'th'], year: '2026', banners: {}, ...over,
  });

  await check('share card: a link to the front page of a demo site says that it is a demo, in both languages, with a picture that exists and its size', () => {
    for (const [lang, word] of [['en', /live demo/], ['th', /เว็บทดลอง/]]) {
      const html = front({ demo: true }, lang);
      assert.match(tag(html, 'og:title'), /^Scholaryx — /);
      assert.match(tag(html, 'og:title'), word);
      assert.match(tag(html, 'og:description'), lang === 'en' ? /made-up data/ : /ข้อมูลสมมติ/);
      assert.equal(tag(html, 'og:image'), 'https://demo.example/assets/share-demo.jpg');
      assert.deepEqual([tag(html, 'og:image:width'), tag(html, 'og:image:height'), tag(html, 'twitter:card')], ['1200', '630', 'summary_large_image']);
      assert.doesNotMatch(html, /\{name\}|sitemode\.share/);
    }
    const picture = fs.readFileSync(path.join(root, 'public', 'assets', 'share-demo.jpg'));
    assert.deepEqual([...picture.subarray(0, 3)], [255, 216, 255]);
    assert.ok(picture.length < 300 * 1024, `${picture.length} bytes`);
  });

  await check('share card: a demo under another name keeps that name and does not show the picture of Scholaryx', () => {
    const html = front({ demo: true, branding: { appName: 'Campus <One>' } });
    assert.equal(tag(html, 'og:title'), 'Campus &lt;One&gt; — live demo');
    assert.doesNotMatch(html, /share-demo/);
  });

  await check('demo back office: no tab is left without anything in it when the locked parts are taken away', () => {
    const html = fs.readFileSync(path.join(root, 'views', 'admin.html'), 'utf8');
    const code = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'admin.js'), 'utf8');
    const own = code.slice(code.indexOf('function removeDemoLocked()'), code.indexOf('function showSystems('));
    const words = (part) => [...part.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    const [views, ids] = [...own.matchAll(/ of \[([^\]]*)\]/g)].map((m) => words(m[1]));
    const tabs = [...html.slice(html.indexOf('id="admin-tabs"'), html.indexOf('data-group=')).matchAll(/data-view="([\w-]+)"/g)].map((m) => m[1]);
    const parts = [...html.matchAll(/<(?:section|form)\b[^>]*\bdata-group="([\w-]+)"[^>]*>/g)].map((m) => ({ group: m[1], id: (/\bid="([\w-]+)"/.exec(m[0]) || [])[1] || '' }));
    assert.ok(tabs.length > 6 && views.length && ids.length, `${tabs.length} tabs`);
    const left = tabs.filter((view) => !views.includes(view));
    assert.deepEqual(left.filter((view) => !parts.some((p) => p.group === view && !ids.includes(`#${p.id}`))), [], 'tabs with nothing in them');
  });

  await check('share card: a real site is not touched: its own name, words and picture', () => {
    const html = front();
    assert.equal(tag(html, 'og:title'), /<title>([^<]*)</.exec(html)[1]);
    assert.equal(tag(html, 'og:description'), tag(html, 'description'));
    assert.doesNotMatch(html, /share-demo|live demo|og:image:width/);
  });
}

module.exports = { shareCardChecks };
