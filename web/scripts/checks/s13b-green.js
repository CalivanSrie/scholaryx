// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const KEY = 'attention:later';
const textOf = (doc, lang) => [doc.title[lang], ...doc.blocks.map((b) => b.text[lang])].join('\n');

async function s13bGreenChecks({ check, root }) {
  await check('s13b green: the acknowledgement pop-up keeps what was closed under one named session storage key, and the cookie notices and the demo privacy notice say so truthfully', async () => {
    const src = fs.readFileSync(path.join(root, 'public', 'js', 'components', 'attention-dialog.js'), 'utf8');
    const uses = [...src.matchAll(/sessionStorage\.(\w+)\(([^,)]*)/g)].map((m) => [m[1], m[2].trim()]);
    assert.deepEqual(uses, [['getItem', `\`${KEY}\``], ['setItem', `\`${KEY}\``]], 'the pop-up reads and writes one key, named where it is used');
    assert.doesNotMatch(src, /\blocalStorage\b/);
    const legal = require(path.join(root, 'server', 'lib', 'legal'));
    for (const mode of ['real', 'demo']) {
      const cookies = legal.documentOf('cookies', mode);
      for (const lang of ['en', 'th']) assert.ok(textOf(cookies, lang).includes(`"${KEY}"`), `the ${mode} cookie notice (${lang}) names "${KEY}"`);
    }
    const demoClaims = [
      [/does not keep data in your browser's (?:local or session storage|local storage or session storage)/, 'en'],
      [/ไม่เก็บข้อมูลไว้ใน local storage หรือ session storage/, 'th'],
    ];
    for (const kind of ['cookies', 'privacy']) {
      const doc = legal.documentOf(kind, 'demo');
      for (const [claim, lang] of demoClaims) assert.doesNotMatch(textOf(doc, lang), claim, `the demo ${kind} notice (${lang}) no longer says that nothing is kept in session storage`);
      assert.match(textOf(doc, 'en'), /does not use (?:your browser's )?local storage/, `the demo ${kind} notice still says local storage is not used`);
    }
  });
}

module.exports = { s13bGreenChecks };
