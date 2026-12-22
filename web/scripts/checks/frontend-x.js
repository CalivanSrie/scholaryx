'use strict';

/**
 * Step 12x front-end bug hunt: the page scripts run in a separate Node process with a small stand-in for
 * the browser (time zone set per run), so what a person sees can be checked without a browser.
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const FAKE_DOM = `
globalThis.Node = class Node {};
class El extends Node {
  constructor(tag) { super(); this.tag = tag; this.attrs = {}; this.children = []; this.listeners = {}; this.dataset = {}; this.style = {}; this.value = ''; this.disabled = false; this.hidden = false; this.textContent = ''; this.className = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  append(...c) { this.children.push(...c); }
  prepend(...c) { this.children.unshift(...c); }
  replaceChildren(...c) { this.children = c; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  fire(type, event = {}) { return Promise.all((this.listeners[type] || []).map((f) => f({ target: this, preventDefault() {}, ...event }))); }
  remove() {}
  focus() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  matches() { return false; }
}
globalThis.El = El;
const docListeners = {};
globalThis.document = {
  hidden: false, cookie: '', fullscreenElement: null,
  documentElement: new El('html'),
  body: new El('body'),
  createElement: (tag) => new El(tag),
  createElementNS: (ns, tag) => new El(tag),
  createTextNode: (text) => String(text),
  addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
  removeEventListener(type, fn) { docListeners[type] = (docListeners[type] || []).filter((f) => f !== fn); },
  querySelector: () => null,
  querySelectorAll: () => [],
};
globalThis.docListeners = docListeners;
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-frontend-x-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'fake-dom.mjs'), FAKE_DOM);
  return dir;
}

function run(dir, body, tz = 'UTC') {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `import './fake-dom.mjs';\nconst js = (p) => import(new URL('./js/' + p, import.meta.url).href);\nconst out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: tz }, encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

async function frontendBugHuntChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('frontend 12x: a date without a time (a deadline, a term start) shows the same day in every time zone the browser is in', async () => {
      for (const tz of ['America/New_York', 'Pacific/Honolulu', 'Asia/Bangkok', 'Pacific/Kiritimati']) {
        const out = run(dir, `const { formatDate } = await js('core/i18n.js');
          return [formatDate('2026-12-11', { lang: 'en' }), formatDate('2026-01-01', { lang: 'th' }), formatDate('2026-12-11', { lang: 'en', month: 'short' })];`, tz);
        assert.deepEqual(out, ['11 December 2026', '1 มกราคม 2569', '11 Dec 2026'], tz);
      }
    });

    await check('frontend 12x: the absence, help request and test-result forms start on (and allow) today\'s date where the person is, also between midnight and 7 in Thailand', async () => {
      for (const file of ['pages/absences.js', 'pages/assistance.js', 'pages/competency-office.js']) {
        const src = fs.readFileSync(path.join(root, 'public', 'js', file), 'utf8');
        const line = /^const today = .*$/m.exec(src);
        assert.ok(line, `${file} has its today()`);
        const out = run(dir, `const realNow = Date.now; Date.now = () => Date.parse('2026-12-11T20:30:00Z');
          const RealDate = Date; globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [RealDate.parse('2026-12-11T20:30:00Z')])); } static now() { return RealDate.parse('2026-12-11T20:30:00Z'); } };
          ${line[0]}
          return today();`, 'Asia/Bangkok');
        assert.equal(out, '2026-12-12', file);
      }
    });

    await check('frontend 12x: pressing a form\'s send button twice (or Enter again) while it is sending sends it once; the button works again when the answer is back', async () => {
      const out = run(dir, `const { guardBusyButtons } = await js('core/boot.js');
        const { api } = await js('core/api.js');
        guardBusyButtons();
        const capture = docListeners.submit[0];
        const button = new El('button');
        button.matches = (s) => s === 'button';
        const form = new El('form');
        form.querySelector = (s) => (s.includes('aria-busy') ? (button.getAttribute('aria-busy') === 'true' ? button : null) : s.includes('search') ? null : button);
        let sent = 0;
        const submit = () => {
          const e = { target: form, submitter: button, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
          capture(e);
          if (!e.stopped) { sent += 1; api('/issues', { method: 'POST', body: { title: 'x' } }).catch(() => {}); }
        };
        submit();
        await tick(5);
        submit();
        submit();
        const whileSending = [sent, pending.length, button.getAttribute('aria-busy')];
        answer(0, { issue: { id: 'i1' } }, 201);
        await tick(20);
        const after = button.getAttribute('aria-busy');
        submit();
        return { whileSending, after, sentAfter: sent };`);
      assert.deepEqual(out, { whileSending: [1, 1, 'true'], after: null, sentAfter: 2 });
    });

    await check('frontend 12x: a search form and a form the lazy loader holds back are not held busy', async () => {
      const out = run(dir, `const { guardBusyButtons } = await js('core/boot.js');
        guardBusyButtons();
        const capture = docListeners.submit[0];
        const mk = (search) => { const b = new El('button'); b.matches = (s) => s === 'button'; const f = new El('form'); f.matches = () => false; f.querySelector = (s) => (s.includes('aria-busy') ? (b.getAttribute('aria-busy') === 'true' ? b : null) : s.includes('search') ? (search ? new El('input') : null) : b); return { b, f }; };
        const s = mk(true);
        capture({ target: s.f, submitter: s.b, defaultPrevented: false, preventDefault() {}, stopImmediatePropagation() {} });
        const held = mk(false);
        capture({ target: held.f, submitter: held.b, defaultPrevented: true, preventDefault() {}, stopImmediatePropagation() {} });
        return [s.b.getAttribute('aria-busy'), held.b.getAttribute('aria-busy')];`);
      assert.deepEqual(out, [null, null]);
    });

    await check('frontend 12x: the attendance QR screen keeps trying after a failed code request and never runs two requests at once', async () => {
      const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'attendance-teach.js'), 'utf8');
      const start = src.indexOf('function showQr(session)');
      let depth = 0;
      let end = src.indexOf('{', start);
      for (; end < src.length; end += 1) {
        if (src[end] === '{') depth += 1;
        else if (src[end] === '}' && --depth === 0) break;
      }
      const fn = src.slice(start, end + 1);
      const out = run(dir, `const h = (tag, props = {}, ...kids) => { const e = new El(tag); e.props = props; e.kids = kids; return e; };
        const t = (k) => k; const enc = encodeURIComponent; const qrSvg = () => new El('svg'); const attError = () => 'failed'; const holdFocus = () => () => {}; const countsText = () => '';
        const calls = [];
        const answers = [];
        const api = (p) => new Promise((resolve, reject) => { calls.push(p); answers.push({ resolve, reject }); });
        const timers = new Map(); let next = 1;
        const setInterval = (fn, ms) => { const id = next++; timers.set(id, { fn, ms }); return id; };
        const clearInterval = (id) => { timers.delete(id); };
        let layer;
        document.body.append = (el) => { layer = el; };
        ${fn}
        showQr({ id: 's1' });
        await tick();
        answers[0].reject(new Error('offline'));
        await tick();
        const afterFail = { calls: calls.length, timers: timers.size };
        for (const { fn } of [...timers.values()]) fn();
        await tick();
        const retried = calls.length;
        const vis = docListeners.visibilitychange[0];
        vis(); vis();
        await tick();
        const sameTime = calls.length;
        answers[1].resolve({ url: '/attend?c=1', code: '123456', now: new Date().toISOString(), expiresAt: new Date(Date.now() + 15000).toISOString() });
        await tick();
        const digits = layer.kids.find((k) => k.props && k.props.class === 'att-qr__digits');
        return { afterFail, retried, sameTime, code: digits.textContent, timers: timers.size };`);
      assert.deepEqual(out, { afterFail: { calls: 1, timers: 1 }, retried: 2, sameTime: 2, code: '123456', timers: 1 });
    });

    await check('frontend 12x: changing province quickly in a Thai address never leaves the districts of the province chosen before, and a failed list does not leave the old one', async () => {
      const out = run(dir, `const { createThaiAddress } = await js('components/thai-address.js');
        const at = (p) => pending.findIndex((x) => x.url.endsWith(p) && !x.done);
        const reply = async (p, items) => { const i = at(p); pending[i].done = true; answer(i, { items }); await tick(5); };
        const a = createThaiAddress({ id: 'x', abroadOption: false });
        await tick(5);
        await reply('/geo/th/provinces', [{ id: 10, th: 'A', en: 'A' }, { id: 50, th: 'B', en: 'B' }]);
        const [province, district] = a.el.children[0].children.map((f) => f.children[1]);
        province.value = '10'; province.fire('change');
        await tick(5);
        province.value = '50'; province.fire('change');
        await tick(5);
        await reply('/provinces/50/districts', [{ id: 5001, th: 'B1', en: 'B1' }]);
        await reply('/provinces/10/districts', [{ id: 1001, th: 'A1', en: 'A1' }]);
        const shown = district.children.map((o) => o.attrs && o.attrs.value).filter(Boolean);
        province.value = '70'; province.fire('change');
        await tick(5);
        const i = at('/provinces/70/districts');
        if (i >= 0) { pending[i].done = true; pending[i].resolve({ ok: false, status: 500, json: async () => ({ error: 'x' }), headers: { get: () => null } }); }
        await tick(10);
        const afterFail = district.children.map((o) => o.attrs && o.attrs.value).filter(Boolean);
        return { shown, afterFail };`);
      assert.deepEqual(out, { shown: ['5001'], afterFail: [] });
      const apply = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'apply-form.js'), 'utf8');
      assert.ok(/const want = province\.value;[\s\S]{0,200}if \(want !== province\.value\) return;/.test(apply), 'the application form checks the province is still the same');
      assert.ok(/const want = district\.value;[\s\S]{0,200}if \(want !== district\.value\) return;/.test(apply), 'the application form checks the district is still the same');
    });

    await check('frontend 12x: an activity code hidden while it loads stays hidden, and an activity editor that cannot load says why', async () => {
      const code = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'activities-code.js'), 'utf8');
      assert.ok(/await api\('\/activities\/me\/code'[^\n]*\n\s*if \(!state\.shown\) return;/.test(code));
      const office = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'activities-office.js'), 'utf8');
      assert.ok(/full = await api\('\/activities\/office\?limit=1&q=' \+ enc\(a\.ref\)\);\s*\} catch \(err\) \{\s*say\(acError\(err\)\);/.test(office));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { frontendBugHuntChecks };
