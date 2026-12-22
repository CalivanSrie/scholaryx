'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const read = (root, ...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const page = (root, file) => read(root, 'public', 'js', 'pages', file);
const css = (root, file) => read(root, 'public', 'css', file);

const FAKE_DOM = `
globalThis.Node = class Node {};
globalThis.Event = class Event { constructor(type, init = {}) { this.type = type; this.bubbles = Boolean(init.bubbles); } };
class El extends Node {
  constructor(tag) { super(); this.tag = tag; this.attrs = {}; this.children = []; this.listeners = {}; this.dataset = {}; this.style = {}; this.value = ''; this.disabled = false; this.hidden = false; this.checked = false; this.indeterminate = false; this.textContent = ''; this.className = ''; this.isConnected = true; this.scrolled = 0; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); if (k === 'checked') this.checked = true; if (k === 'disabled') this.disabled = true; if (k === 'selected') this.selected = true; if (k === 'id') this.id = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  hasChildNodes() { return this.children.length > 0; }
  append(...c) { this.children.push(...c); }
  prepend(...c) { this.children.unshift(...c); }
  replaceChildren(...c) { this.children = c; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  dispatchEvent(e) { (this.listeners[e.type] || []).forEach((f) => f({ target: this, type: e.type, preventDefault() {} })); return true; }
  fire(type, event = {}) { return Promise.all((this.listeners[type] || []).map((f) => f({ target: this, preventDefault() {}, ...event }))); }
  click() { if (this.type === 'checkbox' || this.attrs.type === 'checkbox') this.checked = !this.checked; return this.fire(this.attrs.type === 'checkbox' ? 'change' : 'click'); }
  remove() { this.isConnected = false; }
  focus() { document.activeElement = this; }
  scrollIntoView(o) { this.scrolled += 1; this.scrollOptions = o; }
  showModal() {}
  close() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  matches() { return false; }
  get classList() { const el = this; return { add(c) { el.className = (el.className + ' ' + c).trim(); }, remove(c) { el.className = el.className.split(' ').filter((x) => x !== c).join(' '); }, toggle(c, on) { if (on === undefined ? !el.className.split(' ').includes(c) : on) this.add(c); else this.remove(c); }, contains(c) { return el.className.split(' ').includes(c); } }; }
}
globalThis.El = El;
globalThis.document = {
  hidden: false, cookie: '', activeElement: null,
  documentElement: new El('html'),
  body: new El('body'),
  createElement: (tag) => new El(tag),
  createElementNS: (ns, tag) => new El(tag),
  createTextNode: (text) => String(text),
  addEventListener() {},
  removeEventListener() {},
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementById: () => null,
};
document.activeElement = document.body;
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true, writable: true });
globalThis.location = { pathname: '/staff', origin: 'http://127.0.0.1', href: 'http://127.0.0.1/staff', search: '', hash: '' };
globalThis.window = globalThis;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
const pending = [];
globalThis.pending = pending;
globalThis.fetch = (url, init = {}) => new Promise((resolve, reject) => pending.push({ url: String(url), init, resolve, reject }));
globalThis.answer = (i, data, status = 200) => pending[i].resolve({ ok: status < 400, status, json: async () => data, headers: { get: () => null } });
globalThis.tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
globalThis.walk = (el, test, out = []) => { if (el && typeof el === 'object') { if (test(el)) out.push(el); (el.children || []).forEach((c) => walk(c, test, out)); } return out; };
globalThis.textOf = (el) => (typeof el === 'string' ? el : [el.textContent || '', ...(el.children || []).map(textOf)].join(''));
`;

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-decisions-staff-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'fake-dom.mjs'), FAKE_DOM);
  return dir;
}

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `import './fake-dom.mjs';\nconst js = (p) => import(new URL('./js/' + p, import.meta.url).href);\nconst out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'UTC' }, encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

function serverFiles(root) {
  const out = [];
  const walkDir = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) walkDir(full);
    else if (d.name.endsWith('.js')) out.push(full);
  });
  walkDir(path.join(root, 'server'));
  return out;
}

function contextKeys(root) {
  const keys = new Set();
  for (const file of serverFiles(root)) {
    const src = fs.readFileSync(file, 'utf8');
    const consts = Object.fromEntries([...src.matchAll(/^const ([A-Z_]+) = '([a-z]+)';$/gm)].map((m) => [m[1], m[2]]));
    const value = (v) => (v.startsWith("'") ? v.slice(1, -1) : consts[v]);
    for (const m of src.matchAll(/kind: 'context', key: ('[a-z]+'|[A-Z_]+)/g)) keys.add(value(m[1]));
    for (const m of src.matchAll(/onlyIf: ('[a-z]+'|[A-Z_]+)/g)) keys.add(value(m[1]));
  }
  return [...keys].filter(Boolean).sort();
}

function jobNames(root) {
  const names = new Set();
  for (const file of serverFiles(root)) {
    const src = fs.readFileSync(file, 'utf8');
    if (!/jobs\.every\(/.test(src)) continue;
    const consts = Object.fromEntries([...src.matchAll(/^const ([A-Z_]+) = '([^']+)';$/gm)].map((m) => [m[1], m[2]]));
    for (const m of src.matchAll(/jobs\.every\(\s*'([^']+)'/g)) names.add(m[1]);
    for (const m of src.matchAll(/jobs\.every\(\s*([A-Z_]+)\s*,/g)) if (consts[m[1]]) names.add(consts[m[1]]);
    for (const m of src.matchAll(/\['([a-z][a-z0-9-]*\.[a-z0-9.-]+)', \d+/g)) names.add(m[1]);
  }
  return [...names].sort();
}

const TERM_FILES = ['registration-office-requests.js', 'registration-office-settings.js', 'exam-office-slots.js', 'evaluation-results.js'];

async function decisionsStaffChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('decisions staff 42: every staff term choice is a list of the terms that exist, keeps a term that is not in the list, and falls back to typing only when no terms are set up', async () => {
      const out = run(dir, `const { termPicker } = await js('pages/academics-ui.js');
        const terms = [{ id: '2569-1', name: { en: 'Term 1/2569' } }, { id: '2569-2', name: { en: 'Term 2/2569' } }];
        const list = termPicker('t1', terms, '2569-1');
        const any = termPicker('t2', terms, '', { any: true });
        const odd = termPicker('t3', terms, '2560-9');
        const none = termPicker('t4', [], '');
        const opts = (el) => el.children.filter(Boolean).map((o) => [o.value, Boolean(o.selected)]);
        return { list: [list.tag, opts(list)], any: opts(any), odd: opts(odd), none: [none.tag, none.getAttribute('placeholder')] };`);
      assert.deepEqual(out.list, ['select', [['2569-2', false], ['2569-1', true]]]);
      assert.deepEqual(out.any, [['', true], ['2569-2', false], ['2569-1', false]]);
      assert.deepEqual(out.odd, [['2560-9', true], ['2569-2', false], ['2569-1', false]]);
      assert.deepEqual(out.none, ['input', '2569-1']);
      for (const file of TERM_FILES) {
        const src = page(root, file);
        assert.ok(/termPicker\(/.test(src), `${file} uses the shared term list`);
        assert.ok(!/h\('input'[^\n]*placeholder: '2569-1'/.test(src) && !/input\('rg-[fbi]-term'/.test(src), `${file} has no typed-in term box of its own`);
      }
    });

    await check('decisions staff 43: one "select all shown" box in the request queue, grade tracking and exam list picks every row that can be picked, runs each row\'s own change, and shows a part-picked state', async () => {
      const out = run(dir, `const { selectAllBox } = await js('components/select-all.js');
        const fired = [];
        const boxes = [0, 1, 2].map((i) => { const b = document.createElement('input'); b.setAttribute('type', 'checkbox'); b.addEventListener('change', () => fired.push(i + ':' + b.checked)); return b; });
        boxes[2].disabled = true;
        const all = selectAllBox(() => boxes);
        const label = all.getAttribute('aria-label');
        all.checked = true;
        await all.fire('change');
        const picked = boxes.map((b) => b.checked);
        boxes[0].checked = false;
        boxes[0].dispatchEvent(new Event('change'));
        const part = [all.checked, all.indeterminate];
        all.checked = false;
        await all.fire('change');
        const none = selectAllBox(() => [boxes[2]]);
        return { label, picked, fired, part, after: boxes.map((b) => b.checked), emptyOff: none.disabled };`);
      assert.equal(out.label, 'inbox.selectAll');
      assert.deepEqual(out.picked, [true, true, false]);
      assert.deepEqual(out.part, [false, true]);
      assert.deepEqual(out.after, [false, false, false]);
      assert.deepEqual(out.fired, ['0:true', '1:true', '0:false', '1:false']);
      assert.equal(out.emptyOff, true);
      assert.match(page(root, 'grade-office-tracker.js'), /h\('th', \{ scope: 'col' \}, selectAllBox\(\(\) => boxes\)\)/);
      assert.match(page(root, 'exam-office-slots.js'), /table\(P, \[selectAllBox\(\(\) => boxes\)/);
      assert.match(page(root, 'staff.js'), /wireSelectAll\(\$\('#req-all'\)/);
      assert.match(read(root, 'views', 'staff.html'), /<input type="checkbox" id="req-all"><span data-i18n="inbox.selectAll">/);
    });

    await check('decisions staff 44: the exam list keeps a row\'s edit, cancel and seats buttons side by side on one line (the table scrolls in its own box) instead of stacking them on phones', async () => {
      const src = css(root, 'pages/exam-office.css');
      assert.match(src, /^\.xo-table \.xo-actions \{ flex-wrap: nowrap; \}$/m);
      assert.match(src, /^\.xo-table \.xo-actions \.btn \{ white-space: nowrap; \}$/m);
      assert.match(page(root, 'exam-office-slots.js'), /h\('div', \{ class: 'xo-actions' \}, edit, cancel, seats\)/);
      assert.match(page(root, 'office-tabs.js'), /class: `table-scroll \$\{prefix\}-scroll`/);
    });

    await check('decisions staff 45: after "check file" the import result is scrolled into view (a phone showed only its top edge), and after saving, focus moves to the result because the save button is gone', async () => {
      const out = run(dir, `const { openImportPanel } = await js('components/import-panel.js');
        const def = { key: 'courses', name: { en: 'Courses' }, maxRows: 5000, columns: [{ key: 'code', name: { en: 'Code' }, required: true }] };
        const dialog = openImportPanel(def);
        const result = walk(dialog, (el) => el.className === 'imp-result')[0];
        const file = walk(dialog, (el) => el.id === 'imp-file')[0];
        const check = walk(dialog, (el) => el.tag === 'button' && textOf(el) === 'imports.check')[0];
        file.files = [{ name: 'c.csv' }];
        await file.fire('change');
        const before = result.scrolled;
        check.focus();
        const press = check.fire('click');
        await tick(5);
        answer(0, { total: 2, valid: 1, invalid: 1, ready: 1, unchanged: 0, token: 'tok', errors: [{ line: 3, column: 'code', code: 'required' }], sample: [] });
        await press;
        await tick(5);
        const afterCheck = [result.scrolled, result.scrollOptions && result.scrollOptions.block, document.activeElement === result];
        return { before, afterCheck, live: result.getAttribute('aria-live') };`);
      assert.equal(out.before, 0);
      assert.deepEqual(out.afterCheck, [1, 'start', false]);
      assert.equal(out.live, 'polite');
      const src = read(root, 'public', 'js', 'components', 'import-panel.js');
      assert.match(src, /showDone\(out\);\n\s+reveal\(\);/);
      assert.match(src, /if \(!at \|\| at === document\.body \|\| !at\.isConnected\) \{\n\s+result\.setAttribute\('tabindex', '-1'\);\n\s+result\.focus\(\{ preventScroll: true \}\);/);
    });

    await check('decisions staff 46: the admin overview number cards sit two to a row on a phone (360 px and up) and drop to one column only when two no longer fit (320 px)', async () => {
      const m = /^\.ov-grid \{[^}]*minmax\(min\(100%, ([\d.]+)rem\), 1fr\)[^}]*gap: var\((--sp-\d)\); \}$/m.exec(css(root, 'pages/admin.css'));
      assert.ok(m, 'overview grid rule');
      const token = new RegExp(`^\\s*${m[2]}: ([\\d.]+)rem;$`, 'm').exec(css(root, 'base/tokens.css'));
      assert.ok(token, `${m[2]} in tokens.css`);
      const two = (width) => 2 * Number(m[1]) * 16 + Number(token[1]) * 16 <= width;
      assert.equal(two(390 - 32), true);
      assert.equal(two(360 - 32), true);
      assert.equal(two(320 - 32), false);
    });

    await check('decisions staff 47: on the admin "systems" tab the save bar stays on screen only while a switch is changed and not saved, and goes back to the end of the list when the change is undone', async () => {
      const out = run(dir, `const els = {};
        for (const id of ['systems', 'systems-list', 'systems-save', 'systems-error']) { els[id] = document.createElement(id === 'systems-save' ? 'button' : 'div'); els[id].id = id; }
        const bar = document.createElement('div');
        bar.className = 'save-bar';
        els['systems-save'].closest = (sel) => (sel === '.save-bar' ? bar : null);
        document.querySelector = (sel) => els[sel.replace('#', '')] || null;
        document.getElementById = (id) => els[id] || walk(els['systems-list'], (el) => el.id === id)[0] || null;
        const { setUpSystems } = await js('pages/admin-features.js');
        const ready = setUpSystems();
        await tick(5);
        answer(0, { groups: ['services'], features: [{ key: 'bookings', group: 'services', name: { en: 'Bookings' }, description: { en: '' }, switch: false, on: false, requires: [] }] });
        await ready;
        const at = () => [bar.className, els['systems-save'].disabled];
        const start = at();
        const box = () => walk(els['systems-list'], (el) => el.id === 'sys-bookings')[0];
        box().checked = true;
        await box().fire('change');
        const changed = at();
        box().checked = false;
        await box().fire('change');
        return { start, changed, undone: at() };`);
      assert.deepEqual(out.start, ['save-bar', true]);
      assert.deepEqual(out.changed, ['save-bar save-bar--pending', false]);
      assert.deepEqual(out.undone, ['save-bar', true]);
      const src = css(root, 'pages/admin-features.css');
      assert.match(src, /^\.systems \.save-bar--pending \{ position: sticky;/m);
      assert.match(src, /@media \(max-height: 26em\) \{\n {2}\.systems \.save-bar--pending \{ position: static;/);
    });

    await check('decisions staff 48: a hidden dashboard number shows a plain dash as its value and says "hidden: fewer than k" once, instead of "fewer than 5" twice where it read like a percentage', async () => {
      const src = page(root, 'dashboard.js');
      const body = src.slice(src.indexOf('function renderTiles()'), src.indexOf('function card('));
      assert.match(body, /tile\.suppressed\n\s+\? h\('span', \{ class: 'db-tile__value db-tile__value--hidden', 'aria-hidden': 'true' \}, '—'\)\n\s+: h\('span', \{ class: 'db-tile__value' \}, formatValue\(tile\.value, metric\.unit\)\)/);
      assert.match(src, /if \(tile\.suppressed\) return t\('dashboard\.tileSuppressed'/);
    });

    await check('decisions staff 49: on a wide screen the two name boxes of a record choice list take the free width (2.5 parts each against 1 for the code, which keeps room for a 15-letter code) so a name such as "Higher vocational certificate" is not cut, and narrow screens keep stacking', async () => {
      const src = css(root, 'pages/admin-reclists.css');
      assert.match(src, /@media \(min-width: 80rem\) \{\n {2}\.reclists__row \{ grid-template-columns: minmax\(9\.5rem, 1fr\) minmax\(12rem, 2\.5fr\) minmax\(12rem, 2\.5fr\) auto minmax\(9rem, 1\.25fr\); \}\n\}/);
      assert.match(src, /grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 11rem\), 1fr\)\);/);
      const row = page(root, 'admin-reclists.js');
      assert.ok(row.indexOf("t('reclists.code')") < row.indexOf("t('reclists.nameEn')") && row.indexOf("t('reclists.nameTh')") < row.indexOf("t('reclists.hidden')"), 'code, English name, Thai name, hide, then the rest');
    });

    await check('decisions staff 50: the approval flow page names every approver and condition the system fills in, in Thai and English, instead of showing raw keys such as (holders) or (signers)', async () => {
      const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
      const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));
      const keys = contextKeys(root);
      for (const k of ['holders', 'signers', 'advisor', 'advisors', 'committee', 'managers', 'teachers', 'exceptions']) assert.ok(keys.includes(k), `found ${k} in the flows`);
      const src = page(root, 'admin-flows.js');
      const map = /const CONTEXT_NAMES = (\{[^}]*\});/.exec(src);
      assert.ok(map, 'names for keys that already have words');
      const fixed = Function(`return ${map[1]}`)();
      for (const k of keys) {
        const name = fixed[k] || `workflow.context.${k}`;
        assert.ok(en[name] && th[name], `${k} has a name (${name})`);
        assert.ok(!/[a-z]{4,}/.test(th[name].replace(/\{\w+\}/g, '')), `${name} is Thai in Thai`);
      }
      assert.match(src, /if \(a\.kind === 'context'\) return contextName\(a\.key\) \|\| t\('workflow\.approver\.context', \{ key: a\.key \}\);/);
      assert.match(src, /t\('approvals\.flow\.onlyIf', \{ key: contextName\(s\.onlyIf\) \|\| s\.onlyIf \}\)/);
    });

    await check('decisions staff 51: every scheduled job on the system health page has a plain Thai and English name, with its code kept small underneath for matching the server logs', async () => {
      const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
      const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));
      const names = jobNames(root);
      assert.ok(names.length >= 45, `found the jobs (${names.length})`);
      for (const n of ['fees.bill', 'workflow.sla', 'access-log.heavy', 'backups.rotate', 'grades.release', 'dataexport.build', 'admissions.retention']) assert.ok(names.includes(n), n);
      const src = page(root, 'system-health.js');
      const map = /const JOB_NAMES = (\{[^}]*\});/.exec(src);
      assert.ok(map, 'jobs that already have a name');
      const fixed = Function(`return ${map[1]}`)();
      const missing = names.filter((n) => { const key = fixed[n] || `health.jobName.${n}`; return !en[key] || !th[key]; });
      assert.deepEqual(missing, []);
      assert.match(src, /h\('th', \{ scope: 'row', 'data-label': t\('health\.job\.name'\) \}, jobName\(j\.name\) \|\| j\.name, jobName\(j\.name\) \? h\('small', \{ class: 'sh-job__code' \}, j\.name\) : null\)/);
      assert.match(css(root, 'pages/system-health.css'), /^\.sh-job__code \{ display: block;/m);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { decisionsStaffChecks };
