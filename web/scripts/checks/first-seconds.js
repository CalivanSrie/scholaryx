// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const { onPage } = require('./paused-pages');

const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

async function firstSecondChecks({ check, root }) {
  await check('first seconds: a screen reader does not read out a whole list by itself while the page fills up, and does tell about what changes afterwards', async () => {
    const list = { live: 'polite', setAttribute(name, value) { assert.equal(name, 'aria-live'); this.live = value; } };
    const asked = [];
    let filled = null;
    await onPage(root, ['core/boot.js'], {
      given: { startWaiting: () => () => {}, whenIdle: async () => {}, callsWaiting: () => false },
      all: (selector) => { asked.push(selector); return /\[aria-live="polite"\]/.test(selector) ? [list] : []; },
    }, async ({ load, root: html }) => {
      const { start } = await load('core/boot.js');
      start(async () => { await wait(20); filled = list.live; });
      assert.equal(list.live, 'off', 'quiet from the start');
      for (let i = 0; i < 200 && html.dataset.pageSettled !== '1'; i += 1) await wait(5);
      assert.equal(html.dataset.pageSettled, '1');
      assert.deepEqual([filled, list.live], ['off', 'off'], 'quiet until the reader has seen the finished list');
      for (let i = 0; i < 400 && list.live === 'off'; i += 1) await wait(5);
      assert.equal(list.live, 'polite');
    });
    assert.ok(asked.some((selector) => selector.includes(':not([role="status"])')), 'short messages are read out at once');
  });

  await check('first seconds: on a slow phone the note "loading" waits for the words of the site instead of showing their key', async () => {
    let known = false;
    await onPage(root, ['core/page-load.js'], { given: { t: (key) => (known ? 'Loading…' : key), hasText: () => known } }, async ({ load, body }) => {
      const { startWaiting } = await load('core/page-load.js');
      const over = startWaiting();
      await wait(520);
      assert.deepEqual(body.kids.map((el) => el.kids.at(-1)), [], 'the words are not there yet');
      known = true;
      for (let i = 0; i < 60 && !body.kids.length; i += 1) await wait(10);
      assert.deepEqual(body.kids.map((el) => el.kids.at(-1)), ['Loading…']);
      body.kids[0].remove = () => { body.kids = []; };
      over();
      assert.deepEqual(body.kids, []);
      startWaiting()();
      await wait(450);
      assert.deepEqual(body.kids, [], 'nothing for a page that is quick');
    });
  });
}

module.exports = { firstSecondChecks };
