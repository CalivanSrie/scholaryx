// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const FILTER_BARS = {
  'access-log.js': ['accesslog.search', 'accesslog.show'],
  'activities-office.js': ['activities.searchButton'],
  'activities-office-setup.js': ['activities.filter'],
  'admissions-office-rounds.js': ['admissions.rounds.show'],
  'bookings-office.js': ['bookings.filter'],
  'bookings-office-resources.js': ['bookings.searchButton'],
  'class-lists.js': ['classlists.show'],
  'exam-office-slots.js': ['exams.show'],
  'feedback-office.js': ['feedback.filter.apply'],
  'fees-office.js': ['fees.filter'],
  'fees-office-payments.js': ['fees.filter'],
  'grade-office-changes.js': ['gradestaff.audit.apply'],
};

function node(tag, props, kids) {
  const el = { tag, props: props || {}, kids: [], hidden: false, on: {}, value: '' };
  const add = (list) => { for (const k of list.flat(Infinity)) if (k !== null && k !== undefined && k !== false && k !== '') el.kids.push(k); };
  add(kids);
  return Object.assign(el, {
    append: (...list) => add(list),
    replaceChildren: (...list) => { el.kids = []; add(list); },
    addEventListener: (type, fn) => { el.on[type] = fn; },
    setAttribute: (k, v) => { el.props[k] = v; },
    removeAttribute: (k) => { delete el.props[k]; },
    classList: { add() {}, remove() {} },
    focus() {},
    set textContent(v) { el.kids = [String(v)]; },
    get textContent() { return words(el); },
  });
}
const words = (n) => (typeof n === 'object' ? n.kids.map(words).join('') : String(n));
const all = (n, ok) => (typeof n === 'object' ? [...(ok(n) ? [n] : []), ...n.kids.flatMap((k) => all(k, ok))] : []);

async function openPage(root, name, { answer, address = '' }) {
  const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', `${name}.js`), 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-ui-c-'));
  const known = {
    api: 'export const api = (...a) => globalThis.__uiC.api(...a);',
    dom: 'export const $ = (s) => globalThis.__uiC.$(s); export const h = (...a) => globalThis.__uiC.h(...a); export const icon = (n) => `[${n}]`;',
    i18n: 'export const t = (k) => k; export const pick = (v) => (v && v.en) || ""; export const hasText = () => false; export const getLang = () => "en";',
    boot: 'export const boot = (...a) => globalThis.__uiC.boot(...a); export const start = (main) => { globalThis.__uiC.done = main(); };',
    errors: 'export const errorText = (e) => `error ${e.code}`;',
    'proof-dialog': 'export const withProof = (fn) => fn({});',
  };
  let n = 0;
  const code = src.replace(/import \{([^}]*)\} from '([^']+)';/g, (_, names, from) => {
    const key = path.basename(from, '.js');
    const body = known[key] || names.split(',').map((x) => `export const ${x.trim().split(' ')[0]} = () => null;`).join('\n');
    const file = `m${n += 1}.mjs`;
    fs.writeFileSync(path.join(dir, file), body);
    return `import {${names}} from './${file}';`;
  });
  fs.writeFileSync(path.join(dir, 'page.mjs'), code);
  const els = new Map();
  const $ = (s) => { if (!els.has(s)) els.set(s, node('div', {}, [])); return els.get(s); };
  $('#db-settings').hidden = true;
  const calls = [];
  const stage = { $, h: (tag, props, ...kids) => node(tag, props, kids), boot: async () => ({ me: { dashboard: { view: true } } }), api: async (url, o) => { calls.push(url); return answer(url, calls.length, o); } };
  const saved = Object.fromEntries(['__uiC', 'document', 'location', 'history', 'window'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  put('__uiC', stage);
  put('document', { documentElement: { dataset: {} }, querySelectorAll: () => [] });
  put('location', { href: `http://x.test/p${address}`, search: address });
  put('history', { replaceState() {} });
  put('window', { addEventListener() {}, print() {} });
  const close = () => {
    for (const [k, d] of Object.entries(saved)) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    await import(pathToFileURL(path.join(dir, 'page.mjs')).href);
    await stage.done.catch((err) => { stage.failed = err; });
  } catch (err) {
    close();
    throw err;
  }
  return { $, calls, stage, close };
}

async function uiPolishCChecks({ check, root }) {
  const pub = path.join(root, 'public');
  const css = (...parts) => fs.readFileSync(path.join(pub, 'css', ...parts), 'utf8');
  const js = (...parts) => fs.readFileSync(path.join(pub, 'js', ...parts), 'utf8');

  await check('ui office: search and filter buttons are outlined, so the blue button of a page is the one that creates or saves', () => {
    for (const [file, keys] of Object.entries(FILTER_BARS)) {
      for (const key of keys) {
        const found = js('pages', file).split('\n').flatMap((line) => [...line.matchAll(/class: '(btn[^']*)' \}, t\('([^']+)'\)/g)]).filter((m) => m[2] === key);
        assert.ok(found.length, `${file} ${key}`);
        for (const m of found) assert.match(m[1], /btn--outline/, `${file} ${key}`);
      }
    }
    assert.match(fs.readFileSync(path.join(root, 'views', 'dashboard.html'), 'utf8'), /class="btn btn--outline" id="db-x-show"/);
  });

  await check('ui office: on a phone a list box in a filter bar takes the whole row, and two dates keep sharing one', () => {
    const rule = /@media \(max-width: 36em\) \{\s*:is\(([^)]*)\)[^{]*> \.field:has\(> select, > input\[type="search"\]\) \{ flex-basis: 100%; max-width: none; \}/.exec(css('components', 'field.css'));
    assert.ok(rule);
    for (const bar of ['.ac-bar', '.al-bar', '.ao-bar', '.bk-bar', '.fbo-bar', '.fee-bar', '.go-filters']) assert.ok(rule[1].split(', ').includes(bar), bar);
  });

  await check('ui data quality: a check with nothing to fix shows no buttons, and checks with problems come first', async () => {
    const c = (key, severity, count) => ({ key, severity, count, live: true, name: { en: key }, fix: { href: `/${key}`, label: { en: key } } });
    const page = await openPage(root, 'data-quality', { answer: () => ({ unitId: 'u', units: [], scannedAt: null, checks: [c('a', 'high', 0), c('b', 'medium', 0), c('d', 'medium', 3)] }) });
    try {
      assert.equal(page.stage.failed, undefined);
      const rows = all(page.$('#dq-groups'), (n) => n.props.class === 'dq-check-row');
      assert.deepEqual(rows.map((r) => all(r, (n) => n.props.class === 'dq-check-row__name').map(words)[0]), ['d', 'b', 'a']);
      assert.deepEqual(rows.map((r) => all(r, (n) => n.tag === 'button' || n.tag === 'a').length), [2, 0, 0]);
    } finally {
      page.close();
    }
  });

  await check('ui dashboard: when the server says "too many", the page says so with a try-again button, does not ask again by itself, and the button brings the numbers', async () => {
    let busy = true;
    const data = { unit: { id: 'u1' }, term: 't1', units: [], terms: [], tiles: [], metrics: [], minCell: 5 };
    const page = await openPage(root, 'dashboard', {
      address: '?unitId=u1&termId=t1',
      answer: () => { if (busy) throw Object.assign(new Error('x'), { status: 429, code: 'too_many_requests' }); return data; },
    });
    try {
      assert.equal(page.stage.failed, undefined, 'the refusal is handled on the page');
      assert.equal(page.calls.length, 1);
      const box = page.$('#db-message');
      assert.equal(box.hidden, false);
      assert.match(words(box), /error too_many_requests/);
      assert.equal(page.$('#db-main').hidden, true);
      busy = false;
      await all(box, (n) => n.tag === 'button')[0].on.click();
      assert.equal(page.calls.length, 2);
      assert.equal(box.hidden, true);
      assert.equal(page.$('#db-main').hidden, false);
    } finally {
      page.close();
    }
  });

  await check('ui dashboard: a unit in the address that the viewer cannot open still falls back to the first one', async () => {
    const data = { unit: { id: 'u1' }, term: '', units: [], terms: [], tiles: [], metrics: [], minCell: 5 };
    const page = await openPage(root, 'dashboard', {
      address: '?unitId=gone',
      answer: (url) => { if (url.includes('gone')) throw Object.assign(new Error('x'), { status: 403, code: 'forbidden' }); return data; },
    });
    try {
      assert.deepEqual(page.calls, ['/dashboard?unitId=gone', '/dashboard']);
      assert.equal(words(page.$('#db-message')), '');
    } finally {
      page.close();
    }
  });

  await check('ui back office: the page asks about the demo switch only when the server said this site has one', () => {
    const { register } = require(path.join(root, 'server', 'api', 'admin.js'));
    const say = (siteHost, mayMode) => {
      let get = null;
      const settings = { get: () => ({ auth: { sso: {} } }), secret: () => '', privateDir: '/p', listSecrets: () => [], audit() {} };
      const access = { can: (user, key) => key !== 'system.mode' || mayMode, require() {}, tree: () => ({ rootId: 'root' }), holdsOver: () => true };
      register((m, p, fn) => { if (m === 'GET' && p === '/api/admin/settings') get = fn; }, { db: {}, auth: {}, config: { app: { server: {} } }, settings, access, features: {}, network: {}, siteHost });
      return get({ req: { headers: { host: 'x.test' }, socket: {} }, user: { id: 'a' } });
    };
    return Promise.all([say(null, true), say({ locked: () => true }, true), say({ locked: () => false }, false), say({ locked: () => false }, true)]).then((list) => {
      assert.deepEqual(list.map((x) => x.siteModeSwitch), [false, false, false, true]);
      assert.match(js('pages', 'admin.js'), /snapshot && snapshot\.siteModeSwitch \? setUpSiteMode\(/);
    });
  });

  await check('ui tables: a list that starts with checkboxes keeps the name in view, and an edge shadow says there is more to scroll to', () => {
    const table = css('components', 'table.css');
    const lead = ':has\\(tbody > tr > :first-child > input\\[type="checkbox"\\]:only-child\\) :is\\(th, td\\)';
    assert.match(table, new RegExp(`${lead}:first-child \\{ position: static;`));
    assert.match(table, new RegExp(`${lead}:nth-child\\(2\\) \\{ position: sticky; inset-inline-start: 0;`));
    assert.match(table, /no-repeat local,[\s\S]*no-repeat scroll,/);
    assert.match(table, /@media print \{[\s\S]*\.table-scroll \{ background: none; \}/);
    assert.match(css('pages', 'grade-office.css'), /^\.go-late \{ --row-bg: var\(--c-warn-bg\); \}/m);
  });

  await check('ui boxes: the password box says its request once, the exam box has cancel and save in one row, short buttons are wide enough for a finger', () => {
    assert.match(js('components', 'proof-dialog.js'), /label: how === 'password' \? t\('password\.current'\) : ''/);
    assert.match(js('components', 'proof-form.js'), /label \|\| t\(isCode/);
    const slots = js('pages', 'exam-office-slots.js');
    assert.match(slots, /h\('div', \{ class: 'sheet__actions' \}, h\('button', \{ type: 'submit', class: 'btn btn--primary' \}, t\('exams\.save'\)\)\)/);
    assert.match(slots, /if \(own\) own\.prepend\(close\);/);
    assert.match(css('pages', 'exam-office.css'), /^\.xo-room__assist \{ grid-column: 1 \/ -1; display: flex;/m);
    assert.match(css('components', 'button.css'), /\.btn--sm:not\(\[aria-label\]\) \{ min-width: 4rem; \}/);
    assert.match(css('pages', 'dashboard.css'), /@media \(max-width: 45em\) \{\n  \.db-tiles \{ grid-template-columns: repeat\(auto-fill, minmax\(min\(100%, 9rem\), 1fr\)\); \}/);
  });
}

module.exports = { uiPolishCChecks };
