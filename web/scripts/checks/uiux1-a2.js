// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DOM = `
globalThis.Node = class Node {};
class Text extends Node {
  constructor(text) { super(); this.data = String(text); }
  get textContent() { return this.data; }
}
const simple = (el, selector) => {
  const found = selector.trim().match(/^([a-z0-9]*)((?:\\.[\\w-]+)*)((?:\\[[\\w-]+="[^"]*"\\])*)$/i);
  if (!found) return false;
  const [, tag, classes, attrs] = found;
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  if (classes && !classes.slice(1).split('.').every((c) => el.classList.contains(c))) return false;
  return [...attrs.matchAll(/\\[([\\w-]+)="([^"]*)"\\]/g)].every(([, k, v]) => el.getAttribute(k) === v);
};
class El extends Node {
  constructor(tag) {
    super(); this.tagName = tag.toUpperCase(); this.attrs = {}; this.childNodes = []; this.dataset = {}; this.style = {}; this.listeners = {}; this.className = ''; this.value = '';
    const self = this;
    this.classList = {
      contains: (c) => self.className.split(/\\s+/).includes(c),
      add: (...c) => { for (const x of c) if (!self.classList.contains(x)) self.className = (self.className + ' ' + x).trim(); },
      remove: (...c) => { self.className = self.className.split(/\\s+/).filter((x) => !c.includes(x)).join(' '); },
    };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  append(...c) { this.childNodes.push(...c.map((x) => (x instanceof Node ? x : new Text(x)))); }
  replaceChildren(...c) { this.childNodes = []; this.append(...c); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatchEvent() {}
  get children() { return this.childNodes.filter((x) => x instanceof El); }
  get textContent() { return this.childNodes.map((x) => x.textContent).join(''); }
  set textContent(text) { this.childNodes = []; if (text !== '') this.append(String(text)); }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(selector) { const parts = selector.split(','); return this.all().filter((el) => parts.some((p) => simple(el, p))); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  get tHead() { return this.children.find((c) => c.tagName === 'THEAD') || null; }
  get tFoot() { return this.children.find((c) => c.tagName === 'TFOOT') || null; }
  get tBodies() { return this.children.filter((c) => c.tagName === 'TBODY'); }
  get rows() { return this.children.filter((c) => c.tagName === 'TR'); }
  get cells() { return this.children.filter((c) => c.tagName === 'TD' || c.tagName === 'TH'); }
  get colSpan() { return Number(this.getAttribute('colspan') || 1); }
  get rowSpan() { return Number(this.getAttribute('rowspan') || 1); }
}
globalThis.El = El;
globalThis.observed = [];
globalThis.MutationObserver = class {
  constructor(fn) { this.fn = fn; }
  observe(target) { observed.push({ target, fn: this.fn }); }
  disconnect() {}
};
globalThis.document = {
  cookie: '', documentElement: new El('html'), body: new El('body'),
  createElement: (tag) => new El(tag), createElementNS: (ns, tag) => new El(tag), createTextNode: (text) => new Text(text),
  addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
};
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true, writable: true });
globalThis.location = { pathname: '/home', origin: 'http://127.0.0.1', href: 'http://127.0.0.1/home', search: '', hash: '' };
globalThis.window = globalThis;
globalThis.fetch = () => new Promise(() => {});
globalThis.tableIn = (el) => (el.tagName === 'TABLE' ? el : el.querySelector('table'));
globalThis.shape = (table) => ({
  cards: table.classList.contains('data-table--cards'),
  tools: table.classList.contains('data-table--tools'),
  role: table.getAttribute('role'),
  head: table.tHead.rows[0].cells.map((c) => [c.getAttribute('role'), c.getAttribute('data-card'), c.getAttribute('data-label')]),
  rows: table.tBodies[0].rows.map((r) => [r.getAttribute('role'), r.cells.map((c) => [c.getAttribute('role'), c.getAttribute('data-label'), c.getAttribute('data-card')])]),
});
`;

const read = (root, ...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n/g, '\n');

function functionSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `function ${name} exists`);
  let at = source.indexOf(') {', start) + 2;
  for (let depth = 0; at < source.length; at += 1) {
    if (source[at] === '{') depth += 1;
    else if (source[at] === '}' && --depth === 0) break;
  }
  return source.slice(start, at + 1);
}

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-a2-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'dom.mjs'), DOM);
  return dir;
}

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `import './dom.mjs';\nconst js = (p) => import(new URL('./js/' + p, import.meta.url).href);\nconst out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

const labels = (shape) => shape.rows.map(([, cells]) => cells.map(([, label]) => label));

function rulesInside(css, head) {
  const start = css.indexOf(head);
  if (start < 0) return [];
  let end = css.indexOf('{', start);
  for (let depth = 0; end < css.length; end += 1) {
    if (css[end] === '{') depth += 1;
    else if (css[end] === '}' && --depth === 0) break;
  }
  return [...css.slice(css.indexOf('{', start) + 1, end).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
}

async function uiux1A2Checks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 a2 (learn-18, teach-18, flows-25): a table of an office page says under which column every cell stands, keeps table roles, and names its first cell as the card title', () => {
      const out = run(dir, `const { table } = await js('pages/office-tabs.js');
        const box = table('asg', ['Title', 'Status', 'Score', ''], [['Essay', 'Handed in', '8/10', 'open'], ['Quiz', null, '', '']]);
        const wide = tableIn(box);
        const small = tableIn(table('x', ['A', 'B'], [['1', '2']]));
        return { shape: shape(wide), small: small.classList.contains('data-table--cards') };`);
      assert.equal(out.shape.cards, true);
      assert.equal(out.shape.tools, false);
      assert.equal(out.shape.role, 'table');
      assert.deepEqual(out.shape.head.map(([role]) => role), ['columnheader', 'columnheader', 'columnheader', 'columnheader']);
      assert.deepEqual(labels(out.shape), [['Title', 'Status', 'Score', ''], ['Title', 'Status', 'Score', '']]);
      assert.deepEqual(out.shape.rows[0][1].map(([role, , card]) => [role, card]), [['cell', 'title'], ['cell', null], ['cell', null], ['cell', null]]);
      assert.equal(out.shape.rows[0][0], 'row');
      assert.equal(out.small, false, 'two columns fit a phone as they are');
    });

    await check('uiux1 a2 (learn-18, public-42): tables of credit transfer, class lists and the admissions review have the same labels, and a sort button in a column head stays on the screen', () => {
      const review = read(root, 'public', 'js', 'pages', 'admissions-office-review.js');
      const out = run(dir, `const { table: registry } = await js('pages/registry-ui.js');
        const { h } = await js('core/dom.js');
        const { cardTable } = await js('components/table-cards.js').catch(() => ({ cardTable: (x) => x }));
        const sort = h('button', { type: 'button' }, 'Student ID');
        const list = tableIn(registry(['No', sort, 'Name'], [['1', '690', 'Somchai']]));
        ${functionSource(review, 'table')}
        const applications = tableIn(table(['Number', 'Name', 'Status', ''], [h('tr', {}, h('td', {}, 'A-1'), h('td', {}, 'Somying'), h('td', {}, 'sent'), h('td', {}, h('button', {}, 'Open')))], 'Applications'));
        return { list: shape(list), applications: shape(applications) };`);
      assert.deepEqual(labels(out.list), [['No', 'Student ID', 'Name']]);
      assert.equal(out.list.tools, true);
      assert.deepEqual(out.list.head.map(([, card]) => card), [null, 'tool', null]);
      assert.deepEqual(labels(out.applications), [['Number', 'Name', 'Status', '']]);
    });

    await check('uiux1 a2 (flows-25): a column of tick boxes keeps its "select all" box in the head, and the title is the column after it', () => {
      const out = run(dir, `const { table } = await js('pages/office-tabs.js');
        const { selectAllBox } = await js('components/select-all.js');
        const { h } = await js('core/dom.js');
        const t = tableIn(table('xo', [selectAllBox(() => []), 'Code', 'Room'], [[h('input', { type: 'checkbox' }), 'CS101', 'B2']]));
        return shape(t);`);
      assert.equal(out.tools, true);
      assert.deepEqual(out.head[0].slice(1), ['tool', 'inbox.selectAll']);
      assert.deepEqual(labels(out), [['', 'Code', 'Room']]);
      assert.deepEqual(out.rows[0][1].map(([, , card]) => card), [null, 'title', null]);
    });

    await check('uiux1 a2 (services-12): the fees table labels every line of an invoice under the right column, also the lines below a cell that spans them', () => {
      const fees = read(root, 'public', 'js', 'pages', 'fees.js');
      const out = run(dir, `const { h, icon } = await js('core/dom.js');
        const { t, pick, getLang } = await js('core/i18n.js');
        const { enc, amount, day, when, termTitle, overdueText, statusBadge, planText, sumRows, linesTable } = await js('pages/fees-invoice.js');
        const { cardTable } = await js('components/table-cards.js').catch(() => ({ cardTable: (x) => x }));
        ${functionSource(fees, 'invoiceRows')}
        ${functionSource(fees, 'termBlock')}
        const line = (code) => ({ code, name: { th: code, en: code }, amountSatang: 100, quantity: 1 });
        const block = termBlock({ year: 2026, semester: 1, term: null, invoices: [{ id: 'i', number: 'INV-1', kind: 'tuition', status: 'issued', issuedAt: '2026-06-01T00:00:00Z', receipts: [], lines: [line('A'), line('B')], outstandingSatang: 200, totalSatang: 200, paidSatang: 0, creditSatang: 0 }] }, 'THB');
        return { term: shape(tableIn(block)), lines: shape(tableIn(linesTable([line('A')], 'THB'))) };`);
      assert.deepEqual(labels(out.term), [
        ['fees.time', 'fees.code', 'fees.col.item', 'fees.amount', 'fees.outstanding', 'fees.receipt', 'fees.installments', 'fees.kindLabel'],
        ['fees.code', 'fees.col.item', 'fees.amount'],
      ]);
      assert.deepEqual(out.term.rows[1][1].map(([, , card]) => card), [null, null, null], 'a continuation line has no title of its own');
      assert.deepEqual(labels(out.lines), [['fees.code', 'fees.name', 'fees.quantity', 'fees.amount']]);
    });

    await check('uiux1 a2 (learn-18): summary rows across columns, a row heading and rows added later are labelled too', () => {
      const out = run(dir, `const { h } = await js('core/dom.js');
        const { cardTable } = await js('components/table-cards.js');
        const body = h('tbody', {}, h('tr', {}, h('td', {}, '1'), h('th', { scope: 'row' }, 'Name'), h('td', {}, '3'), h('td', {}, 'A')));
        const t = cardTable(h('table', {}, h('thead', {}, h('tr', {}, ...['Code', 'Name', 'Credits', 'Grade'].map((x) => h('th', {}, x)))), body));
        body.append(h('tr', {}, h('th', { scope: 'row', colspan: 2 }, 'This term'), h('td', { colspan: 2 }, 'GPA 3.50')));
        for (const o of observed) if (o.target === body) o.fn();
        return shape(t);`);
      assert.deepEqual(out.rows[0][1].map(([role, , card]) => [role, card]), [['cell', null], ['rowheader', 'title'], ['cell', null], ['cell', null]]);
      assert.deepEqual(out.rows[1][1], [['rowheader', '', 'title'], ['cell', '', 'wide']]);
    });

    await check('uiux1 a2 (learn-18): the attempts of a course are named "Attempt 1" to "Attempt 8", not a bare number', () => {
      const courses = read(root, 'public', 'js', 'pages', 'graduation-courses.js');
      const out = run(dir, `const { h } = await js('core/dom.js');
        const { t } = await js('core/i18n.js');
        const { cardTable } = await js('components/table-cards.js').catch(() => ({ cardTable: (x) => x }));
        const ATTEMPTS = 8;
        const courseRow = () => h('tr', {}, ...Array.from({ length: 15 }, () => h('td', {}, '')));
        ${functionSource(courses, 'table')}
        return shape(tableIn(table([{}])));`);
      assert.deepEqual(labels(out)[0].slice(7, 9), ['graduation.col.attempt 1', 'graduation.col.attempt 2']);
      for (const lang of ['th', 'en']) assert.ok(JSON.parse(read(root, 'public', 'i18n', `${lang}.json`))['graduation.col.attempt'], lang);
    });

    await check('uiux1 a2: every table of rows that a page builds becomes cards on a phone; only the grid for typing grades keeps its sideways scroll', () => {
      const pages = path.join(root, 'public', 'js', 'pages');
      const own = ['grade-entry-grid.js', 'grade-staff-chart.js', 'registration-results.js', 'class-timetable-exams.js'];
      const missed = [];
      for (const name of fs.readdirSync(pages).filter((f) => f.endsWith('.js') && !own.includes(f))) {
        const source = read(pages, name);
        const built = (source.match(/h\('table', \{ class: [`'](?:[^`'\n]* )?data-table[ '`]/g) || []).length;
        const carded = (source.match(/cardTable\(/g) || []).length;
        if (built > carded) missed.push(`${name}: ${built - carded}`);
      }
      assert.deepEqual(missed, []);
    });
    await check('uiux1 a2 (units-15): a table of three columns or more on a faculty or office page of the website names the column of every value, so it can be shown as cards on a phone', () => {
      const { richBody } = require(path.join(root, 'server', 'lib', 'rich-block-html.js'));
      const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
      const draw = (head, rows) => richBody({ type: 'table', title: '', head, rows }, { esc, attr: esc, head: '', headingId: 'h', label: 'aria-label="x"' });
      const html = draw(['Programme', 'Years', 'Fee "term"'], [['Accounting', '4', '19,000'], ['', '2', '']]);
      assert.match(html, /<tbody><tr><th scope="row">Accounting<\/th><td data-label="Years">4<\/td><td data-label="Fee &quot;term&quot;">19,000<\/td><\/tr>/);
      assert.match(html, /<tr><td data-label="Programme"><\/td><td data-label="Years">2<\/td>/);
      assert.doesNotMatch(draw(['A', 'B'], [['1', '2']]), /data-label/);
    });

    await check('uiux1 a2 (robust-08): in the high contrast mode of Windows the chosen menu entry, tab or chip has a frame, and cards and class periods have edges', () => {
      const rules = rulesInside(read(root, 'public', 'css', 'base', 'reset.css'), '@media (forced-colors: active)');
      const drawn = (part, property) => rules.some((r) => new RegExp(`(^|[\\s,(])${part.replace(/[.[\]()"]/g, '\\$&')}(?![\\w-])`).test(r.selector) && r.body.includes(property));
      for (const state of ['[aria-current]:not([aria-current="false"])', '[aria-selected="true"]', '[aria-pressed="true"]', '[data-holds-current="true"]']) assert.ok(drawn(state, 'solid Highlight'), state);
      for (const card of ['.stat-card', '.quick-tile', '.ann', '.doc-card', '.status-card', '.gd-card']) assert.ok(drawn(card, 'border: 1px solid CanvasText'), card);
      for (const period of ['.wk-item', '.wk-list__item']) assert.ok(drawn(period, 'outline: 1px solid CanvasText'), period);
    });

    const sheet = (...parts) => read(root, 'public', 'css', ...parts);
    const top = (css, selector) => css.split('\n}\n').join('\n').match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]()>]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] || '';

    await check('uiux1 a2 (robust-09): the document store goes to one column when large text leaves too little room, because its two columns start at a width in em', () => {
      const hub = sheet('pages', 'hub.css');
      assert.ok(rulesInside(hub, '@media (min-width: 60em)').some((r) => r.selector === '.hub' && /grid-template-columns: 15\.5rem/.test(r.body)));
      assert.doesNotMatch(hub, /@media \(min-width: \d+px\)/);
    });

    await check('uiux1 a2 (robust-18): a very long unbroken word in an announcement, a request, a document name or a person\'s name wraps instead of widening the page', () => {
      for (const [file, selector] of [['pages/home.css', '.greeting > div'], ['pages/home.css', '.ann'], ['pages/status.css', '.status-card'], ['pages/profile.css', '.profile-head'], ['components/doc-card.css', '.doc-card']]) {
        assert.match(top(sheet(...file.split('/')), selector), /overflow-wrap: anywhere/, selector);
      }
      for (const [file, selector] of [['pages/home.css', '.ann-list'], ['pages/status.css', '.status-list'], ['pages/profile.css', '.profile-head'], ['components/doc-card.css', '.doc-list']]) {
        assert.match(top(sheet(...file.split('/')), selector), /grid-template-columns: minmax\(0, 1fr\)/, selector);
      }
    });

    await check('uiux1 a2 (robust-19): with text at twice the size on a phone the names in the bottom bar fit their place, and a page tab left alone wraps instead of being cut', () => {
      const bar = rulesInside(sheet('base', 'shell.css'), '@media (min-width: 320px) and (max-width: 20em)');
      assert.ok(bar.some((r) => r.selector === '.app-nav__link span' && /font-size: min\(var\(--fs-label\), 4\.6vw\)/.test(r.body)));
      const tabs = rulesInside(sheet('components', 'tabs.css'), '@media (max-width: 959.98px)');
      assert.ok(tabs.some((r) => r.selector.startsWith('.topbar .staff-tabs:not(:has(') && /white-space: normal/.test(r.body) && /min-width: 0/.test(r.body)));
    });

    await check('uiux1 a2 (robust-13): share buttons, sort headings, the contact and exam headings and the text of a cancelled request reach 4.5:1', () => {
      const { contrast, palette, cssRules } = require(path.join(root, 'scripts', 'checks', 'a11y.js'));
      const { color } = palette(root);
      const rules = cssRules(root);
      const decl = (selector, property) => rules.find((r) => r.selector === selector && r.decl[property])?.decl[property];
      const reaches = (name, fg, bg) => {
        const got = contrast(color(fg), color(bg));
        assert.ok(got >= 4.5, `${name}: ${fg} on ${bg} is ${got.toFixed(2)}`);
      };
      for (const name of ['facebook', 'line', 'x']) reaches(`share ${name}`, '#ffffff', decl(`.st-share--${name}`, 'background'));
      reaches('sort heading', decl('.rg-sort', 'color'), 'var(--c-surface-2)');
      reaches('contact heading', decl('.ct-h3', 'color'), 'var(--c-bg)');
      reaches('exam problems heading', decl('.xo-blocking', 'color'), 'var(--c-bg)');
      assert.equal(decl('.status-card--cancelled', 'opacity'), undefined, 'a see-through card washes out its green step names and buttons');
      reaches('step done', decl('.step--done', 'color'), decl('.status-card--cancelled', 'background'));
      reaches('soft button', 'var(--c-primary-strong)', 'var(--c-info-bg)');
      assert.doesNotMatch(decl('.st-share__btn:hover', 'filter'), /brightness\(1\./, 'lighter on hover would lose the contrast again');
    });

    await check('uiux1 a2 (office-28): tick boxes, links and sort headings in tables are at least 24 px to press', () => {
      const { cssRules } = require(path.join(root, 'scripts', 'checks', 'a11y.js'));
      const rules = cssRules(root);
      const px = (value) => (/rem$/.test(value || '') ? parseFloat(value) * 16 : 0);
      for (const selector of ['.data-table :is(th, td) > input[type="checkbox"]:only-child', '.ae-table input[type="checkbox"]']) {
        const r = rules.find((x) => x.selector === selector && x.decl.width);
        assert.ok(px(r?.decl.width) >= 24 && px(r?.decl.height) >= 24, `${selector} ${r?.decl.width}`);
      }
      for (const selector of ['.data-table td a:not([class*="btn"])', '.rg-sort']) {
        const r = rules.find((x) => x.selector === selector && x.decl['min-height']);
        assert.ok(px(r?.decl['min-height']) >= 24, selector);
        assert.equal(r.decl.display, 'inline-block', `${selector}: a height only counts on a box`);
      }
      assert.ok(rules.some((x) => x.selector === '.data-table small' && x.decl['font-size'] === '.875em'), 'small print in a table stays above 12 px');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { uiux1A2Checks };
