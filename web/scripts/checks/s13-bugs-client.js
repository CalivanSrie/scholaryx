'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const FAKE_DOM = `
globalThis.Node = class Node {};
class El extends Node {
  constructor(tag) { super(); this.tag = tag; this.attrs = {}; this.children = []; this.listeners = {}; this.dataset = {}; this.style = {}; this.value = ''; this.hidden = false; this.textContent = ''; this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false }; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  append(...c) { this.children.push(...c); }
  prepend(...c) { this.children.unshift(...c); }
  replaceChildren(...c) { this.children = c; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener() {}
  remove() {}
  focus() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest(s) { return s === this.tag ? this : null; }
  matches(s) { return s === this.tag; }
}
globalThis.El = El;
const docListeners = {};
globalThis.docListeners = docListeners;
globalThis.document = {
  hidden: false, cookie: '',
  documentElement: new El('html'),
  body: new El('body'),
  createElement: (tag) => new El(tag),
  createElementNS: (ns, tag) => new El(tag),
  createTextNode: (text) => String(text),
  addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
  removeEventListener() {},
  dispatchEvent() { return true; },
  querySelector: () => null,
  querySelectorAll: () => [],
};
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true, writable: true });
globalThis.location = { pathname: '/home', origin: 'http://127.0.0.1', href: 'http://127.0.0.1/home', search: '', hash: '' };
globalThis.window = globalThis;
const pending = [];
globalThis.pending = pending;
globalThis.fetch = (url, init = {}) => new Promise((resolve, reject) => pending.push({ url: String(url), init, resolve, reject }));
globalThis.answer = (i, data, status = 200) => pending[i].resolve({ ok: status < 400, status, json: async () => data, headers: { get: () => null } });
globalThis.tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
`;

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13-bugs-client-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'fake-dom.mjs'), FAKE_DOM);
  return dir;
}

function run(dir, body, env = {}) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `import './fake-dom.mjs';\nconst js = (p) => import(new URL('./js/' + p, import.meta.url).href);\nconst out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 30000, env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

function functionText(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start !== -1, `${name} is there`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (!depth) return src.slice(start, i + 1);
    }
  }
  throw new Error(`${name} has no end`);
}

async function s13BugsClientChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('s13 front end: a button whose click saves something is held busy until the answer is back, so a double click saves once (a new test batch, a notice, a webhook resend)', async () => {
      const out = run(dir, `const { api } = await js('core/api.js');
        const button = new El('button');
        const inner = new El('span');
        inner.closest = (s) => (s === 'button' ? button : null);
        globalThis.event = { type: 'click', target: inner };
        api('/competency/batches', { method: 'POST', body: {} }).catch(() => {});
        globalThis.event = undefined;
        await tick(5);
        const whileSending = button.getAttribute('aria-busy');
        answer(0, { batch: { id: 'cb1' } }, 201);
        await tick(30);
        const after = button.getAttribute('aria-busy');
        const reader = new El('button');
        globalThis.event = { type: 'click', target: reader };
        api('/competency/batches').catch(() => {});
        api('/notifications/count', { method: 'POST', body: {}, background: true }).catch(() => {});
        globalThis.event = undefined;
        await tick(5);
        const readOnly = reader.getAttribute('aria-busy');
        const typed = new El('button');
        globalThis.event = { type: 'submit', target: typed };
        api('/issues', { method: 'POST', body: {} }).catch(() => {});
        globalThis.event = undefined;
        await tick(5);
        return { whileSending, after, readOnly, submitEvent: typed.getAttribute('aria-busy'), calls: pending.length };`);
      assert.deepEqual(out, { whileSending: 'true', after: null, readOnly: null, submitEvent: null, calls: 4 });
    });

    await check('s13 front end: on the demo site the read-only admin can still close a dialog (the "stay signed in" warning, a confirm box) and is told when a form is locked', async () => {
      const src = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'boot.js'), 'utf8');
      const text = functionText(src, 'holdWrites');
      const listeners = [];
      const shown = [];
      const fakeDocument = { documentElement: { dataset: {} }, addEventListener: (type, fn) => listeners.push([type, fn]) };
      const holdWrites = new Function('document', 'toast', 't', `${text}\nreturn holdWrites;`)(fakeDocument, (words, options) => shown.push([words, options && options.tone]), (key) => key);
      holdWrites();
      const submit = listeners.find(([type]) => type === 'submit')[1];
      const form = (selector) => ({ matches: (s) => s.split(',').map((x) => x.trim()).includes(selector), querySelector: () => null });
      const send = (target) => {
        const e = { target, held: false, preventDefault() { this.held = true; }, stopImmediatePropagation() {} };
        submit(e);
        return e.held;
      };
      assert.equal(send(form('[method="dialog"]')), false, 'a dialog form closes');
      assert.equal(send(form('[role="search"]')), false, 'a search form still searches');
      assert.equal(shown.length, 0);
      assert.equal(send(form('[method="post"]')), true, 'a saving form is held');
      assert.deepEqual(shown, [['sitemode.error.demo_locked', 'error']]);
    });

    await check('s13 front end: the "who viewed my data" date filter is a search form, so the demo admin (read only) can still use it', async () => {
      const out = run(dir, `await js('core/i18n.js');
        const views = await js('pages/privacy-views.js');
        const box = new El('div');
        views.render(box).catch(() => {});
        await tick(5);
        const find = (el) => (el && el.tag === 'form' ? el : el && el.children ? el.children.map(find).find(Boolean) : null);
        const form = find(box);
        return form ? form.attrs.role || null : 'no form';`);
      assert.equal(out, 'search');
    });

    await check('s13 front end: numbers on the system health and backups pages follow the page language, not the browser\'s (an English page in a German browser shows 1,234.5, not 1.234,5)', async () => {
      for (const file of ['pages/system-health.js', 'pages/backups.js']) {
        const src = fs.readFileSync(path.join(root, 'public', 'js', file), 'utf8');
        const line = /^const num = .*$/m.exec(src);
        assert.ok(line, `${file} has its num()`);
        const out = run(dir, `const { formatNumber } = await js('core/format.js');
          ${line[0]}
          return [num(1234.56), num(0.25, 2)];`, { LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8' });
        assert.deepEqual(out, ['1,234.6', '0.25'], file);
      }
      const loose = [];
      const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.js') && /\.toLocaleString\(\)|NumberFormat\(undefined/.test(fs.readFileSync(p, 'utf8'))) loose.push(path.relative(root, p));
      });
      walk(path.join(root, 'public', 'js'));
      assert.deepEqual(loose, [], 'numbers formatted in the browser\'s language');
    });

    await check('s13 front end: every record list the admin can edit (programme type too) has a heading in Thai and English', async () => {
      const F = require(path.join(root, 'server', 'lib', 'records', 'fields.js'));
      for (const lang of ['th', 'en']) {
        const dict = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
        const missing = [...F.CUSTOM_LISTS].filter((list) => !dict[`reclists.list.${list}`]);
        assert.deepEqual(missing, [], lang);
      }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { s13BugsClientChecks };
