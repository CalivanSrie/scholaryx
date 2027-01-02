// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { onSite } = require('./sign-in-rules');

const APP = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36 ScholaryxApp/1';

async function oldBrowserChecks({ check, root }) {
  await check('old browser asvs3 3.7.5: a browser that lacks a protection the site counts on is told so, and one that has them all sees nothing', () => {
    const source = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'old-browser.js'), 'utf8');
    assert.doesNotMatch(source, /=>|\b(?:let|const|import|export)\b|`|\?\.|\?\?/, 'an old browser can read the script itself');
    const shown = ({ window = {}, script = { noModule: false }, without = '' } = {}) => {
      const box = { hidden: true, removeAttribute(name) { if (name === 'hidden') this.hidden = false; } };
      const all = { SecurityPolicyViolationEvent: class {}, crossOriginIsolated: false, fetch() {}, isSecureContext: true, crypto: { subtle: {} }, ...window };
      delete all[without];
      vm.runInNewContext(source, { window: all, document: { getElementById: (id) => (id === 'old-browser' ? box : null), createElement: () => script } });
      return !box.hidden;
    };
    assert.equal(shown(), false);
    assert.equal(shown({ window: { isSecureContext: false, crypto: {} } }), false, 'plain http while trying it out has no crypto.subtle in any browser');
    assert.equal(shown({ script: {} }), true, 'no modules');
    for (const without of ['SecurityPolicyViolationEvent', 'crossOriginIsolated', 'fetch', 'crypto']) assert.equal(shown({ without }), true, without);
  });

  await check('old browser asvs3 3.7.5: the sign-in page carries the warning in the language of the visitor, hidden, and a note for a browser without JavaScript; the app, which checks by itself, does not', () => onSite(root, {}, async (site) => {
    const text = async (lang, options = {}) => (await site.browser(options).call('GET', `/login?lang=${lang}`, { headers: { Accept: 'text/html' } })).data;
    const words = (lang) => JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
    for (const lang of ['th', 'en']) {
      const html = await text(lang);
      const dict = words(lang);
      assert.match(html, /<script src="\/js\/core\/old-browser\.js[^"]*" defer><\/script>/);
      assert.ok(/<div class="old-browser" id="old-browser" role="alert" hidden>/.test(html) && html.includes(dict['oldBrowser.text']), lang);
      const note = /<noscript>([\s\S]*?)<\/noscript>/.exec(html);
      assert.ok(note && note[1].includes(dict['oldBrowser.noScript']), lang);
    }
    assert.ok(!(await text('en', { agent: APP })).includes('old-browser'));
  }));
}

module.exports = { oldBrowserChecks };
