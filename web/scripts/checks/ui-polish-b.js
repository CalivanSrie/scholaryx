// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const FAKE_DOM = `
globalThis.Node = class Node {};
class El extends Node {
  constructor(tag) { super(); this.tag = tag; this.attrs = {}; this.children = []; this.listeners = {}; this.dataset = {}; this.style = {}; this.value = ''; this.hidden = false; this.textContent = ''; this.className = ''; this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false }; }
  get id() { return this.attrs.id || ''; }
  set id(v) { this.attrs.id = String(v); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  append(...c) { this.children.push(...c); }
  replaceChildren(...c) { this.children = c; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  matches() { return false; }
}
globalThis.El = El;
globalThis.places = {};
globalThis.walk = (el, out = []) => { if (el && typeof el === 'object') { out.push(el); (el.children || []).forEach((c) => walk(c, out)); } return out; };
globalThis.textOf = (el) => (typeof el === 'string' ? el : el.textContent || (el.children || []).map(textOf).join(''));
globalThis.document = {
  hidden: false, cookie: '', documentElement: new El('html'), body: new El('body'),
  createElement: (tag) => new El(tag), createElementNS: (ns, tag) => new El(tag), createTextNode: (text) => String(text),
  addEventListener() {}, removeEventListener() {}, querySelectorAll: () => [],
  querySelector: (s) => places[s] || Object.values(places).flatMap((p) => walk(p)).find((el) => '#' + el.id === s) || null,
};
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true, writable: true });
globalThis.location = { pathname: '/', origin: 'http://127.0.0.1', href: 'http://127.0.0.1/', search: '', hash: '' };
globalThis.window = globalThis;
globalThis.MutationObserver = class { observe() {} };
globalThis.pause = (ms) => new Promise((r) => setTimeout(r, ms));
globalThis.asked = [];
globalThis.serve = (routes) => { globalThis.fetch = async (url) => { const u = String(url); asked.push(u); const hit = routes.find(([re]) => re.test(u)); return { ok: Boolean(hit), status: hit ? 200 : 404, json: async () => (hit ? hit[1] : { error: 'not_found' }), headers: { get: () => null } }; }; };
`;

function runner(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-ui-polish-b-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'fake-dom.mjs'), FAKE_DOM);
  let n = 0;
  return {
    run(body) {
      n += 1;
      const file = path.join(dir, `run-${n}.mjs`);
      fs.writeFileSync(file, `import './fake-dom.mjs';\nconst js = (p) => import(new URL('./js/' + p, import.meta.url).href);\nconst out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
      const r = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 30000 });
      if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
      return JSON.parse(r.stdout.trim().split('\n').pop());
    },
    done: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

async function uiPolishBChecks({ check, root }) {
  const pub = path.join(root, 'public');
  const css = (file) => fs.readFileSync(path.join(pub, 'css', 'pages', file), 'utf8');
  const js = (file) => fs.readFileSync(path.join(pub, 'js', file), 'utf8');
  const { run, done } = runner(root);
  try {
    await check('ui b: the export button of graduation applications shows only to people the export answers, and an advisor gets no office parts', () => {
      const page = (types, office) => run(`for (const v of ['applications', 'student', 'rules', 'status']) places['#gd-view-' + v] = new El('section');
        serve([[/\\/api\\/imports\\/types/, { types: ${JSON.stringify(types)} }]]);
        const { setUpOffice } = await js('pages/graduation-office.js');
        const views = setUpOffice({ renderCheck: () => new El('div'), canAskStatus: false, office: ${office} });
        await pause(30);
        const links = walk(places['#gd-view-applications']).filter((el) => el.tag === 'a' && /graduation-candidates\\/export/.test(el.attrs.href));
        return { views: Object.keys(views), shown: links.filter((a) => !a.hidden).length, asked: asked.length };`);
      assert.equal(page([], true).shown, 0, 'a person with graduation.view only');
      assert.equal(page([{ key: 'graduation-candidates' }], true).shown, 1, 'a person with graduation.manage');
      const advisor = page([], false);
      assert.deepEqual([advisor.views, advisor.shown, advisor.asked], [['student'], 0, 0]);
    });

    await check('ui b: the competency office offers the export only inside the import and export panel, which opens for those who may use it', () => {
      const shown = (types) => run(`serve([[/\\/api\\/imports\\/types/, { types: ${JSON.stringify(types)} }], [/\\/competency\\/batches/, { items: [] }], [/\\/competency\\/types/, { types: [] }], [/\\/competency\\/scope/, { terms: [], units: [] }]]);
        const { setUpOffice } = await js('pages/competency-office.js');
        const box = new El('div');
        await setUpOffice(box)();
        await pause(30);
        return walk(box).filter((el) => (el.tag === 'a' && /\\/export/.test(el.attrs.href)) || /import-open/.test(el.className)).map((el) => el.tag);`);
      assert.deepEqual(shown([]), [], 'a person with competency.approve only');
      assert.deepEqual(shown([{ key: 'competency-results' }]), ['button']);
    });

    await check('ui b: the student search of the graduation page says how much to type and says when nobody is found', () => {
      const out = run(`places['#gd-view-student'] = new El('section');
        for (const v of ['applications', 'rules', 'status']) places['#gd-view-' + v] = new El('section');
        serve([[/\\/graduation\\/students\\?q=/, { students: [] }]]);
        const { setUpOffice } = await js('pages/graduation-office.js');
        setUpOffice({ renderCheck: () => new El('div'), canAskStatus: false, office: false });
        const box = places['#gd-view-student'];
        const input = walk(box).find((el) => el.id === 'gd-find');
        const hint = walk(box).filter((el) => el.id === input.attrs['aria-describedby']).map(textOf);
        input.value = 'zz';
        input.listeners.input.forEach((f) => f());
        await pause(400);
        return { hint, text: textOf(walk(box).find((el) => el.className === 'gd-found')) };`);
      assert.deepEqual(out, { hint: ['recpage.findHint'], text: 'recpage.findNone' });
    });

    await check('ui b: results of a term can be sent for approval only while some of them are not sent or published', () => {
      const out = run(`const { hasUnsent } = await js('pages/graduation-office.js');
        const row = (published, batchId = null) => ({ published, batchId });
        const of = (items, all = items.length, batches = []) => hasUnsent({ items, counts: { normal: all }, batches });
        return [hasUnsent({ items: [], counts: {}, batches: [] }), of([row(true)]), of([row(true), row(false)]), of([row(false, 'a')], 1, [{ id: 'a', status: 'pending' }]), of([row(false, 'a')], 1, [{ id: 'a', status: 'draft' }]), of([row(true)], 5)];`);
      assert.deepEqual(out, [false, false, true, false, true, true]);
      assert.match(js('pages/standing.js'), /submit\.hidden = !hasUnsent\(data\);/);
    });

    await check('ui b: the parts of a registry page are tabs in the page header, marked with the open one, and picking one keeps the same row', () => {
      const out = run(`places['.topbar .container'] = new El('div');
        places['.topbar__title'] = Object.assign(new El('h1'), { textContent: 'Thesis' });
        places['.rg-page'] = Object.assign(new El('div'), { id: 'th-root' });
        const { tabs } = await js('pages/registry-ui.js');
        const list = [{ id: 'own', label: 'Mine' }, { id: 'office', label: 'Office' }];
        const picked = [];
        tabs(list, 'own', (id) => picked.push(id));
        tabs(list, 'office', (id) => picked.push(id));
        const rows = places['.topbar .container'].children;
        rows[0].children[0].onclick();
        return { rows: rows.length, role: rows[0].attrs.role, cls: rows[0].className, panel: rows[0].dataset.tabpanel, tabs: rows[0].children.map((b) => [b.attrs.role, b.attrs['aria-selected']]), picked };`);
      assert.deepEqual(out, { rows: 1, role: 'tablist', cls: 'staff-tabs', panel: 'th-root', tabs: [['tab', 'false'], ['tab', 'true']], picked: ['own'] });
      for (const name of ['credit-transfer', 'integrity', 'thesis']) assert.match(fs.readFileSync(path.join(root, 'views', `${name}.html`), 'utf8'), /\/css\/components\/tabs\.css/, name);
    });

    await check('ui b: roll call opens from the first column, which stays in view on a phone', () => {
      const out = run(`serve([[/\\/api\\/attendance\\/sections/, { items: [{ sectionId: 's1', courseCode: 'CS101', courseName: 'X', section: '01', students: 1, held: 0, warn: 0, limit: 0 }] }]]);
        const { teachView } = await js('pages/attendance-teach.js');
        const box = new El('div');
        await teachView(box);
        const row = walk(box).filter((el) => el.tag === 'tr')[1];
        return row.children.map((td) => walk(td).filter((el) => el.tag === 'button').length);`);
      assert.deepEqual(out, [1, 0, 0, 0, 0, 0]);
      assert.match(js('pages/attendance-teach.js'), /confirmBox\(t\('attendance\.cancelConfirm'/);
    });

    await check('ui b: an incident report takes its section from the list of sections the teacher teaches, and a code only for another section', () => {
      const src = js('pages/integrity.js');
      assert.match(src, /const sectionId = \(\) => \(chooseField\.hidden \|\| choose\.value === OTHER \? section\.value\.trim\(\) : choose\.value\);/);
      assert.match(src, /sectionId: sectionId\(\) \|\| null,/);
      assert.match(src, /section\.parentElement\.hidden = choose\.value !== OTHER;/);
    });

    await check('ui b: rows, cards and lists of the teacher and office pages keep their room on a phone', () => {
      assert.match(css('staff.css'), /@media \(max-width: 30em\) \{\n {2}\.job > \.job__head:not\(:has\(> \.job__pick:not\(:empty\)\)\) \{ grid-template-columns: minmax\(0, 1fr\); \}/);
      assert.match(css('graduation.css'), /\.gd-links:not\(:has\(> :not\(\[hidden\]\)\)\) \{ display: none; \}/);
      assert.match(css('graduation.css'), /@media \(max-width: 36em\) \{\n {2}\.gd-bar \.field \{ flex-basis: 100%; max-width: none; \}/);
      assert.match(css('grade-entry.css'), /\.ge-head:not\(:has\(> :not\(\[hidden\]\)\)\) \{ display: none; \}/);
      assert.match(css('teacher.css'), /#tc-timetable \{[^}]*background: var\(--c-surface\)/);
      assert.match(css('teaching-timetables.css'), /\.tt-howto \{[^}]*list-style: decimal/);
      assert.match(css('system-health.css'), /\.sh-detail \{[^}]*list-style: disc/);
      assert.match(css('advisor.css'), /\.adv-check input \{ width: 1\.125rem; height: 1\.125rem;/);
      assert.doesNotMatch(css('registry-ui.css'), /\.rg-card \{ padding: 0\.75rem; \}/);
    });
  } finally {
    done();
  }
}

module.exports = { uiPolishBChecks };
