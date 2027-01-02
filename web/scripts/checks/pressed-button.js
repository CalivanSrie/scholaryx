// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const STARTS = /(?:=>|\bfunction\b[^{;]*\))\s*$/;

function handlerBefore(code, at) {
  let depth = 0;
  for (let i = at; i >= 0; i -= 1) {
    if (code[i] === '}') depth += 1;
    else if (code[i] === '{') {
      if (depth) depth -= 1;
      else if (STARTS.test(code.slice(Math.max(0, i - 200), i))) return code.slice(i + 1, at);
    }
  }
  return '';
}

function readsAfterWaiting(code) {
  return [...code.matchAll(/\.currentTarget\b/g)].filter((m) => /\bawait\b/.test(handlerBefore(code, m.index))).map((m) => code.slice(0, m.index).split('\n').length);
}

function scriptsUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? scriptsUnder(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
}

async function pressedButtonChecks({ check, root }) {
  await check('pressed button: approving and signing still know their button after the question "Please confirm"', async () => {
    assert.deepEqual(readsAfterWaiting('const go = async (e) => {\n  if (!(await ask({ a: 1 }))) return;\n  const b = e.currentTarget;\n};'), [3], 'the check finds the mistake');
    assert.deepEqual(readsAfterWaiting('const go = async (e) => {\n  const b = e.currentTarget;\n  if (!(await ask())) return;\n  b.focus();\n};'), []);
    const dir = path.join(root, 'public', 'js');
    const found = scriptsUnder(dir).flatMap((file) => readsAfterWaiting(fs.readFileSync(file, 'utf8')).map((line) => `${path.relative(dir, file).replace(/\\/g, '/')}:${line}`));
    assert.deepEqual(found, [], 'the browser clears event.currentTarget as soon as a handler waits, so the button is read before');
  });
}

module.exports = { pressedButtonChecks };
