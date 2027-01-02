// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const UNTIL = new Date(Date.now() + 5 * 3600e3).toISOString();
const GONE = Object.assign(new Error('not_found'), { status: 404, code: 'not_found' });
const NAMED = /import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g;

const element = (tag = 'div', attrs = {}, kids = []) => ({
  tag, attrs, kids, hidden: false, value: '', dataset: {},
  addEventListener(type, done) { if (type === 'load') setImmediate(done); },
  append(...more) { this.kids.push(...more); },
  replaceChildren(...more) { this.kids = more; },
  after(next) { this.next = next; },
  closest() { return this; },
});

async function onPage(root, files, { given = {}, holds = () => true, all = () => [] }, use) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-paused-'));
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const stubs = new Map();
  put('package.json', '{"type":"module"}');
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, 'public', 'js', file), 'utf8');
    put(file, text);
    for (const [, names, from] of text.matchAll(NAMED)) {
      const at = path.posix.join(path.posix.dirname(file), from);
      if (files.includes(at)) continue;
      const list = stubs.get(at) || new Set();
      for (const name of names.split(',')) if (name.trim()) list.add(name.split(' as ')[0].trim());
      stubs.set(at, list);
    }
  }
  for (const [at, names] of stubs) put(at, [...names].map((n) => `export const ${n} = (...args) => globalThis.__given(${JSON.stringify(n)}, args);\n`).join(''));

  const parts = new Map();
  const part = (selector) => {
    if (!holds(selector)) return null;
    if (!parts.has(selector)) parts.set(selector, element());
    return parts.get(selector);
  };
  const page = { root: { dataset: {} }, head: element('head'), body: { ...element('body'), prepend() {} }, part, begin: null };
  const known = {
    h: (tag, attrs = {}, ...kids) => element(tag, attrs, kids),
    t: (key) => key,
    $: part,
    icon: (name) => name,
    start: (main) => { page.begin = main; },
    ...given,
  };
  const stage = {
    __given: (name, args) => (known[name] ? known[name](...args) : undefined),
    location: { search: '', hash: '', pathname: '/', origin: 'https://docs.uni.example' },
    document: {
      documentElement: page.root, head: page.head, body: page.body, title: '',
      querySelector: part, querySelectorAll: all, getElementById: () => null, addEventListener() {}, dispatchEvent() {},
    },
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    window: { addEventListener() {} },
  };
  const saved = Object.keys(stage).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const [key, value] of Object.entries(stage)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try {
    return await use({ ...page, load: (file) => import(pathToFileURL(path.join(dir, file)).href), run: async (file) => { await import(pathToFileURL(path.join(dir, file)).href); await page.begin(); } });
  } finally {
    for (const [key, before] of saved) {
      if (before) Object.defineProperty(globalThis, key, before);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function pausedPageChecks({ check, root }) {
  await check('paused pages: while personal data is paused, a part that is closed says so instead of saying that the item was deleted', async () => {
    await onPage(root, ['core/errors.js'], {}, async ({ load, root: html }) => {
      const { errorText } = await load('core/errors.js');
      assert.equal(errorText(GONE), 'common.notFound');
      html.dataset.paused = '1';
      assert.equal(errorText(GONE), 'hold.closed');
      assert.deepEqual([{ status: 500 }, { status: 0, code: 'offline' }, { status: 429 }].map(errorText), ['common.error', 'common.offline', 'common.tooMany'], 'other problems keep their own words');
    });
  });

  await check('paused pages: every page of a signed-in person tells about the pause under its header, and nothing is loaded for it when there is none', async () => {
    const visit = (me, places) => onPage(root, ['core/boot.js', 'components/hold-notice.js'], {
      given: { api: async () => me, loadBranding: async () => ({ appName: 'Docs', features: [], auth: {} }) },
      holds: (selector) => places.includes(selector),
    }, async ({ load, root: html, head, part }) => {
      const { boot } = await load('core/boot.js');
      assert.equal((await boot({ page: 'fees', titleKey: 'fees.pageTitle' })).me, me);
      const after = () => places.filter((selector) => part(selector).next);
      for (let i = 0; i < 40 && !after().length; i += 1) await new Promise((done) => { setTimeout(done, 5); });
      const [place] = after();
      return { paused: html.dataset.paused, place, notice: place && part(place).next, styles: head.kids.map((k) => k.attrs.href) };
    });
    const paused = { user: { id: 'u1' }, hold: { until: UNTIL, contact: '' } };
    const seen = await visit(paused, ['.app-main > .topbar']);
    assert.ok(seen.notice, 'the notice is there');
    assert.deepEqual([seen.notice.attrs.class, seen.notice.kids[0].attrs.class], ['container', 'hold-banner'], 'as wide as the content of the page');
    assert.match(JSON.stringify(seen.notice.kids), /hold\.bannerTitle.*hold\.bannerBody.*hold\.bannerContactOffice/);
    assert.deepEqual([seen.paused, seen.styles], ['1', ['/css/components/hold-notice.css']]);
    const home = await visit(paused, ['.home__summary', '.app-main > .topbar']);
    assert.deepEqual([home.place, home.notice.attrs.class], ['.home__summary', 'hold-banner'], 'below the cards of the front page, which lie over its header');
    assert.deepEqual(await visit({ user: { id: 'u1' } }, ['.app-main > .topbar']), { paused: undefined, place: undefined, notice: undefined, styles: [] });
  });

  await check('paused pages: the calendar page puts its form away while it cannot be used, and the feedback pages are not blank', async () => {
    const calendar = (me, answer) => onPage(root, ['pages/calendar-links.js'], { given: { boot: async () => ({ me }), api: async () => answer(), skeletons: () => [], enabledLanguages: () => [], errorState: (again) => ({ again }) } },
      async ({ run, part }) => {
        await run('pages/calendar-links.js');
        const first = part('#cal-create').hidden;
        const problem = part('#cal-list').kids[0];
        if (problem && problem.again) await problem.again();
        return [first, part('#cal-create').hidden];
      });
    const list = { items: [], sources: ['classes'], max: 3, languages: ['th'] };
    let calls = 0;
    const later = () => { calls += 1; if (calls === 1) throw GONE; return list; };
    assert.deepEqual(await calendar({ user: {} }, later), [true, false], 'back as soon as the page works');
    calls = 0;
    assert.deepEqual(await calendar({ user: {}, calendarLocked: true }, later), [true, true], 'an account that may not make links never sees it');
    assert.deepEqual(await calendar({ user: {} }, () => list), [false, false]);

    await onPage(root, ['pages/feedback.js'], { given: { boot: async () => ({ me: { feedback: { send: false } } }), nothingHere: () => 'nothing here' } }, async ({ run, part }) => {
      await run('pages/feedback.js');
      assert.deepEqual(part('.fbk-page').kids, ['nothing here']);
    });
    let tabs = null;
    await onPage(root, ['pages/feedback-office.js'], { given: { boot: async () => ({ me: { feedback: { office: false } } }), setUpTabs: (prefix, page, names) => { tabs = names; return async () => {}; } } }, ({ run }) => run('pages/feedback-office.js'));
    assert.deepEqual(tabs, [], 'no tab, so the shared "nothing for you" shows');
  });

  await check('paused pages: the notice names a person only when one is known, in the bell and on the phone', async () => {
    const { noticeWords } = require(path.join(root, 'server', 'lib', 'notice-words.js'));
    for (const lang of ['th', 'en']) {
      const words = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
      const told = (who) => String(noticeWords({ kind: 'hold', reason: 'sso_linked', until: UNTIL, who }, { lang, timeZone: 'Asia/Bangkok' }));
      assert.ok(told('').includes(words['hold.reason.sso_linked']), told(''));
      assert.ok(!told('').includes(words['hold.someone']) && !told('').includes('('), told(''));
      assert.ok(told('Somsri').includes('(Somsri)'), told('Somsri'));
    }
    assert.match(fs.readFileSync(path.join(root, 'public', 'js', 'components', 'notifications.js'), 'utf8'), /t\(n\.who \? 'hold\.notice\.account' : 'hold\.notice\.system'/);
  });
}

module.exports = { pausedPageChecks, onPage };
