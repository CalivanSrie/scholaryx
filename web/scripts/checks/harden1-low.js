// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

async function forgotWorld(run) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-harden1-low-'));
  try {
    const { register } = require('../../server/api/reset');
    const sent = [];
    const routes = {};
    register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
      db: {
        findUserByLogin: async (id) => (id === 's-0001' ? { id: 'u1', studentId: 's-0001', name: 'S', email: 's@example.ac.th', passwordHash: 'x' } : null),
        findUserById: async () => null,
        updateUser: async () => null,
      },
      auth: { endAllSessions() {} }, settings: { privateDir: tmp, audit() {} }, config: { app: { server: {} } },
      mail: { passwordResetReady: () => true, passwordReset(user, token) { sent.push(token); } }, rateLimits: { take() {} },
    });
    const ask = async (ip, times = 1) => {
      const before = sent.length;
      for (let i = 0; i < times; i += 1) {
        assert.deepEqual(await routes['POST /api/auth/forgot']({ req: { headers: {}, socket: { remoteAddress: ip } }, body: { identifier: 's-0001' } }), { ok: true });
      }
      return sent.length - before;
    };
    await run(ask);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function harden1LowChecks({ check }) {
  await check('harden1 H8-7: reset links asked for from another address do not use up the owner\'s own; one account gets at most 6 an hour', () => forgotWorld(async (ask) => {
    assert.equal(await ask('203.0.113.7', 10), 3, 'one address gets three');
    assert.equal(await ask('10.20.0.7'), 1, 'the owner still gets a link');
    assert.equal(await ask('2001:db8:1:1::1', 5), 2, 'six in all');
    assert.equal(await ask('198.51.100.7'), 0);
  }));

  await check('harden1 H6a-1: a CSV cell with a formula after spaces or a line break stays text', () => {
    const { cell } = require('../../server/lib/csv');
    for (const text of [' =1+1', '\n=1+1', '  @SUM(A1)', '\u00a0+1', ' -1']) assert.equal(cell(text), `"'${text}"`);
    for (const text of ['a =1', ' plain', '', '  ']) assert.equal(cell(text), `"${text}"`);
  });

  await check('harden1 H6a-2: text after a drawing that holds a self-closing one is kept, and nothing of the drawing is', () => {
    const { sanitizeHtml } = require('../../server/lib/html-sanitize');
    assert.equal(sanitizeHtml('<p>before</p><svg><svg/><text>x</text></svg><p>after</p>'), '<p>before</p><p>after</p>');
    assert.equal(sanitizeHtml('<math><math /></math><p>after</p>'), '<p>after</p>');
    assert.equal(sanitizeHtml('<svg><svg></svg><script>1</script></svg><p>after</p>'), '<p>after</p>');
    assert.equal(sanitizeHtml('<script><script/>alert(1)</script>alert(2)'), '');
  });

  await check('harden1 H6a-3: a link keeps &tab=, &colon= and &lt= in its address, and a hidden javascript: is still refused', () => {
    const { sanitizeHtml } = require('../../server/lib/html-sanitize');
    const href = (html) => (/href="([^"]*)"/.exec(sanitizeHtml(html)) || [])[1];
    assert.equal(href('<a href="https://example.org/?a=1&tab=2&colon=3&lt=4">x</a>'), 'https://example.org/?a=1&amp;tab=2&amp;colon=3&amp;lt=4');
    assert.equal(href('<a href="https://example.org/?a=1&amp;tab=2">x</a>'), 'https://example.org/?a=1&amp;tab=2');
    for (const bad of ['javascript&colon;alert(1)', 'java&Tab;script:alert(1)', 'java&NewLine;script&colon;alert(1)', '&#106;avascript:alert(1)', '&#x6aavascript:alert(1)']) assert.equal(href(`<a href="${bad}">x</a>`), undefined, bad);
  });

  await check('harden1 H6a-4: a text cut at its longest never ends in half an emoji', () => {
    const { str } = require('../../server/lib/http');
    assert.equal(str('abc😀', 4), 'abc');
    assert.equal(str('abc😀', 5), 'abc😀');
    assert.equal(encodeURIComponent(str('ก'.repeat(199) + '😀')), encodeURIComponent('ก'.repeat(199)));
  });

  await check('harden1 H1b-2: the list of things to do is asked for again as soon as a person\'s roles or place change', async () => {
    const { createAttention } = require('../../server/lib/attention');
    const a = createAttention({ now: () => 1000000 });
    const sources = [async (u) => (u.role === 'staff' || (u.roles || []).length
      ? [{ kind: 'privacy_notice', id: 'n1', title: { en: 'For staff', th: '' }, href: '/privacy', since: '2026-12-01T00:00:00Z' }] : [])];
    assert.equal((await a.list(sources, { id: 'u1', role: 'staff' })).length, 1);
    assert.equal((await a.list(sources, { id: 'u1', role: 'student' })).length, 0);
    assert.equal((await a.list(sources, { id: 'u1', role: 'student', roles: [{ roleId: 'r1' }] })).length, 1);
    assert.equal((await a.list(sources, { id: 'u1', role: 'student', roles: [] })).length, 0);
  });

  await check('harden1: reading an Excel file prepares its patterns once, not once per cell', () => {
    const { readXlsx, writeXlsx } = require('../../server/lib/imports/xlsx');
    const buf = writeXlsx([{ name: 'a', rows: Array.from({ length: 200 }, (_, y) => ['a', 'b', 'c', 'd', y]) }]);
    const Real = globalThis.RegExp;
    let made = 0;
    globalThis.RegExp = new Proxy(Real, { construct(target, args) { made += 1; return new target(...args); } });
    let rows;
    try {
      rows = readXlsx(buf);
    } finally {
      globalThis.RegExp = Real;
    }
    assert.equal(rows.length, 200);
    assert.deepEqual(rows[199].cells, ['a', 'b', 'c', 'd', '199']);
    assert.ok(made < 50, `${made} patterns made for 1000 cells`);
  });
}

module.exports = { harden1LowChecks };
