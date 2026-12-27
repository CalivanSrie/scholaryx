'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const read = (root, ...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const exists = (root, ...p) => fs.existsSync(path.join(root, ...p));

function files(dir, ext) {
  const out = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const full = path.join(d, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name.endsWith(ext)) out.push(full);
  });
  walk(dir);
  return out.sort();
}

function rule(css, selector) {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) return '';
  return css.slice(at, css.indexOf('}', at) + 1);
}

function sandbox(root, copies, stubs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-decisions-ui-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  for (const [from, to] of Object.entries(copies)) {
    fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
    fs.copyFileSync(path.join(root, from), path.join(dir, to));
  }
  for (const [to, text] of Object.entries(stubs)) {
    fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
    fs.writeFileSync(path.join(dir, to), text);
  }
  return { url: (file) => pathToFileURL(path.join(dir, file)).href, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const DOM_STUB = `
export function h(tag, attrs = {}, ...kids) {
  const listeners = {};
  const el = {
    tag, attrs: { ...attrs }, children: [], listeners, removed: false,
    append(...more) { for (const k of more.flat()) if (k !== null && k !== undefined && k !== false && k !== '') el.children.push(k); },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    setAttribute(n, v) { el.attrs[n] = String(v); },
    removeAttribute(n) { delete el.attrs[n]; },
    remove() { el.removed = true; },
  };
  el.append(...kids);
  return el;
}
export function icon(name) { return { tag: 'icon', name }; }
`;
const I18N_STUB = `export const calls = []; export function t(key, vars) { calls.push([key, vars]); return key; }`;

function luminance(hex) {
  const v = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const onWhite = (hex) => 1.05 / (luminance(hex) + 0.05);

class FakeEl {
  constructor(doc, attrs = {}) {
    this.ownerDocument = doc;
    this.attrs = { ...attrs };
    this.kids = [];
    this.parent = null;
    this.dataset = {};
    this.hidden = false;
    this.disabled = false;
    this._tab = undefined;
  }
  get id() { return this.attrs.id || ''; }
  set id(v) { this.attrs.id = v; }
  get tabIndex() { return this._tab === undefined ? -1 : this._tab; }
  set tabIndex(v) { this._tab = v; this.attrs.tabindex = String(v); }
  getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  hasAttribute(n) { return n in this.attrs; }
  add(child) { child.parent = this; this.kids.push(child); return child; }
  all() { return this.kids.flatMap((k) => [k, ...k.all()]); }
  querySelectorAll(sel) { return sel === '[role="tab"]' ? this.all().filter((e) => e.attrs.role === 'tab') : []; }
  closest(sel) {
    for (let e = this; e; e = e.parent) {
      if (sel === '[role="tablist"]' && e.attrs.role === 'tablist') return e;
      if (sel === '[hidden]' && e.hidden) return e;
    }
    return null;
  }
}

function fakeDoc() {
  const doc = { els: [] };
  doc.make = (attrs) => { const el = new FakeEl(doc, attrs); doc.els.push(el); return el; };
  doc.getElementById = (id) => doc.els.find((e) => e.id === id) || null;
  return doc;
}

async function decisionsUiChecks({ check, root }) {
  await check('ui decisions 61: error toasts stay until closed, others pause while pointed at or focused', async () => {
    const box = sandbox(root, { 'public/js/core/toast.js': 'core/toast.js' }, { 'core/dom.js': DOM_STUB, 'core/i18n.js': I18N_STUB });
    const timers = [];
    const realSet = global.setTimeout;
    const region = { appended: [], append(el) { this.appended.push(el); } };
    global.document = { getElementById: () => region, body: { append() {} } };
    global.setTimeout = (fn, ms) => { timers.push(ms); return timers.length; };
    try {
      const { toast } = await import(box.url('core/toast.js'));
      toast('Saving failed', { tone: 'error' });
      assert.equal(timers.length, 0, 'an error toast must not time out');
      const err = region.appended[0];
      assert.equal(err.attrs.role, 'alert');
      const close = err.children.find((c) => c.tag === 'button');
      assert.ok(close, 'an error toast has a close button');
      assert.equal(close.attrs['aria-label'], 'common.close');
      close.listeners.click[0]();
      assert.equal(err.removed, true);
      toast('Role changed', { persist: true });
      assert.equal(timers.length, 0, 'persist: true keeps a toast');
      toast('Saved');
      assert.deepEqual(timers, [4500]);
      const info = region.appended[2];
      assert.ok(info.listeners.focusin && info.listeners.pointerenter, 'a timed toast pauses on focus and pointer');
    } finally {
      global.setTimeout = realSet;
      delete global.document;
      box.done();
    }
    for (const f of ['admin-roles.js', 'admin-org.js', 'admin-user-roles.js', 'admin-users.js']) {
      assert.doesNotMatch(read(root, 'public/js/pages', f), /duration: 9000/, f);
    }
  });

  await check('ui decisions 70: tabs get aria-controls and their panels role=tabpanel and aria-labelledby', async () => {
    const box = sandbox(root, { 'public/js/core/tab-keys.js': 'core/tab-keys.js' }, {});
    try {
      const { rove } = await import(box.url('core/tab-keys.js'));
      const doc = fakeDoc();
      const list = doc.make({ id: 'req-tabs', role: 'tablist' });
      const a = list.add(doc.make({ role: 'tab', 'aria-selected': 'true' }));
      a.dataset.view = 'open';
      const b = list.add(doc.make({ role: 'tab', 'aria-selected': 'false' }));
      b.dataset.view = 'done';
      const pa = doc.make({ id: 'req-view-open' });
      const pb = doc.make({ id: 'req-view-done' });
      rove(list);
      assert.equal(a.getAttribute('aria-controls'), 'req-view-open');
      assert.equal(b.getAttribute('aria-controls'), 'req-view-done');
      assert.equal(pa.getAttribute('role'), 'tabpanel');
      assert.equal(pa.getAttribute('aria-labelledby'), a.id);
      assert.equal(pb.getAttribute('aria-labelledby'), b.id);
      assert.equal(pa.getAttribute('tabindex'), '0');

      const shared = doc.make({ id: 'inbox-tabs', role: 'tablist' });
      const x = shared.add(doc.make({ role: 'tab', 'aria-selected': 'false' }));
      const y = shared.add(doc.make({ role: 'tab', 'aria-selected': 'true' }));
      const panel = doc.make({ id: 'inbox-views' });
      rove(shared);
      assert.equal(x.getAttribute('aria-controls'), 'inbox-views');
      assert.equal(y.getAttribute('aria-controls'), 'inbox-views');
      assert.equal(panel.getAttribute('aria-labelledby'), y.id, 'a shared panel is labelled by the selected tab');
    } finally {
      box.done();
    }
    assert.match(read(root, 'views/inbox.html'), /id="inbox-views"/);
  });

  await check('ui decisions 53, 54, 66: tab bars and chips wrap, one tab hides the bar, shared parts live in components', () => {
    const tabs = read(root, 'public/css/components/tabs.css');
    const bar = rule(tabs, '.staff-tabs');
    assert.match(bar, /flex-wrap: wrap/);
    assert.doesNotMatch(bar, /overflow-x/);
    assert.match(tabs, /\.staff-tabs:not\(:has\(> :not\(\[hidden\]\) ~ :not\(\[hidden\]\)\)\) \{ display: none; \}/);
    const chips = rule(read(root, 'public/css/components/chip.css'), '.chips');
    assert.match(chips, /flex-wrap: wrap/);
    assert.doesNotMatch(chips, /overflow-x|scrollbar-width/);
    const card = read(root, 'public/css/components/card.css');
    for (const sel of ['.card', '.card__head', '.field-grid', '.staff-list', '.row-card']) assert.ok(rule(card, sel), sel);
    assert.ok(rule(read(root, 'public/css/components/status-tag.css'), '.status-tag'));
    for (const f of ['public/css/pages/staff.css', 'public/css/pages/admin.css']) {
      const css = read(root, f);
      for (const sel of ['.staff-tabs', '.card', '.card__head', '.status-tag', '.row-card', '.admin-tabs']) {
        assert.equal(rule(css, sel), '', `${f} still defines ${sel}`);
      }
    }
    const views = files(path.join(root, 'views'), '.html');
    for (const v of views) {
      const html = fs.readFileSync(v, 'utf8');
      const name = path.basename(v);
      assert.match(html, /components\/status-tag\.css/, name);
      if (/pages\/(staff|admin)\.css/.test(html)) {
        assert.match(html, /components\/tabs\.css/, name);
        assert.match(html, /components\/card\.css/, name);
      }
    }
  });

  await check('ui decisions 59: every page status label uses the one status-tag', () => {
    const old = ['badge-soft', 'rg-chip', 'sch-status', 'sh-status', 'bk-status', 'ac-status', 'rec-tag', 'gp-tag', 'ig-badge', 'role-chip'];
    const bad = [];
    for (const f of files(path.join(root, 'public/js'), '.js')) {
      const src = fs.readFileSync(f, 'utf8');
      for (const m of src.matchAll(/class: [`']([^`']*)[`']/g)) {
        const classes = m[1].split(/\s+/);
        if (classes.some((c) => old.includes(c)) && !classes.includes('status-tag') && !classes.includes('field__input')) bad.push(`${path.basename(f)}: ${m[1]}`);
      }
    }
    assert.deepEqual(bad, []);
    const tag = read(root, 'public/css/components/status-tag.css');
    for (const tone of ['--neutral', '--warn', '--success', '--danger']) assert.match(tag, new RegExp(`\\.status-tag${tone}`));
  });

  await check('ui decisions 57, 56: inputs and buttons share 2.75rem, bottom bar labels take two lines', () => {
    const field = rule(read(root, 'public/css/components/field.css'), '.field__input');
    const btn = rule(read(root, 'public/css/components/button.css'), '.btn');
    assert.match(field, /min-height: 2\.75rem/);
    assert.match(btn, /min-height: 2\.75rem/);
    const shell = read(root, 'public/css/base/shell.css');
    const label = shell.split('\n').find((l) => l.startsWith('.app-nav__link span {'));
    assert.match(label, /-webkit-line-clamp: 2/);
    assert.doesNotMatch(label, /text-overflow: ellipsis|white-space: nowrap/);
  });

  await check('ui decisions 55: one language switch look (EN/TH segmented) on every page', () => {
    const chip = read(root, 'public/css/components/chip.css');
    assert.match(chip, /\.segmented button,\n\.segmented a \{/);
    assert.match(chip, /\.segmented a\[aria-current\]/);
    assert.match(read(root, 'public/js/components/lang-switch.js'), /\{ short = true, onPick = null \} = \{\}/);
    const landing = read(root, 'server/lib/landing-page.js');
    const calls = [...landing.matchAll(/langLinks\(c, '([^']*)'\)/g)].map((m) => m[1]);
    assert.ok(calls.length >= 3);
    for (const c of calls) assert.match(c, /^segmented\b/);
  });

  await check('ui decisions 65: the show-password button shows the eye while the password is hidden', () => {
    const view = read(root, 'views/login.html');
    const button = view.slice(view.indexOf('id="toggle-password"'), view.indexOf('</button>', view.indexOf('id="toggle-password"')));
    assert.match(button, /icons\.svg#eye"/);
    assert.doesNotMatch(button, /aria-pressed/);
    const js = read(root, 'public/js/pages/login.js');
    assert.match(js, /\$\{show \? 'eye-off' : 'eye'\}/);
    assert.doesNotMatch(js, /aria-pressed/);
  });

  await check('ui decisions 67: the primary button text reaches 4.5:1 on its lightest colour', () => {
    const branding = require(path.join(root, 'server/lib/branding.js'));
    const tokens = read(root, 'public/css/base/tokens.css');
    const fallback = tokens.match(/--c-primary-btn: var\(--brand-primary-btn, (#[0-9A-Fa-f]{6})\)/);
    assert.ok(fallback);
    assert.ok(onWhite(fallback[1]) >= 4.5, `${fallback[1]} is ${onWhite(fallback[1]).toFixed(2)}:1`);
    const d = branding.BRAND_DEFAULTS;
    assert.equal(branding.buttonTop(d.primary, d.primaryStrong), fallback[1].toUpperCase());
    const btn = read(root, 'public/css/components/button.css');
    assert.match(btn, /linear-gradient\(180deg, var\(--c-primary-btn\), var\(--c-primary-strong\)\)/);
    assert.match(btn, /\.btn--primary:hover \{ filter: brightness\(\.9\d?\); \}/);
  });

  await check('ui decisions 68: brand colours below WCAG AA are refused with an error and the default is used', () => {
    const branding = require(path.join(root, 'server/lib/branding.js'));
    const { used, errors } = branding.checkBrandColors({ primaryStrong: '#3399FF', navy: '#0B1640', accent: '#123456' });
    assert.equal(used.primaryStrong, branding.BRAND_DEFAULTS.primaryStrong);
    assert.deepEqual(errors.map((e) => [e.key, e.reason]), [['primaryStrong', 'low_contrast'], ['accent', 'low_contrast']]);
    const logged = [];
    const realError = console.error;
    console.error = (msg) => logged.push(String(msg));
    let css;
    try {
      css = branding.buildBrandCss({ colors: { primary: '#2A7DE1', primaryStrong: '#3399FF' } });
    } finally {
      console.error = realError;
    }
    assert.doesNotMatch(css, /#3399FF/);
    assert.match(css, /--brand-primary: #2A7DE1;/);
    assert.ok(logged.some((l) => /colors\.primaryStrong #3399FF refused: contrast .*\(WCAG 2\.2 AA\)/.test(l)), logged.join('\n'));
    const top = css.match(/--brand-primary-btn: (#[0-9A-F]{6});/);
    assert.ok(top, 'a custom primary gets its own button colour');
    assert.ok(onWhite(top[1]) >= 4.5);
    assert.match(read(root, 'server/lib/mail-layout.js'), /checkBrandColors\(/);
  });

  await check('ui decisions 63: forms with long text are guarded and stay unsaved until the server accepts them', async () => {
    const box = sandbox(root, { 'public/js/core/guards.js': 'core/guards.js' }, {
      'core/api.js': 'export function api() { return Promise.resolve({}); } export const lastContact = 0;',
      'core/app-shell.js': 'export const stopPhoneNotices = async () => {};',
      'core/dom.js': DOM_STUB,
      'core/i18n.js': I18N_STUB,
    });
    const on =(target) => { target.l = {}; target.addEventListener = (type, fn) => { target.l[type] = fn; }; return target; };
    const root2 = on({});
    global.document = on({});
    global.window = on({});
    try {
      const { guardUnsaved } = await import(box.url('core/guards.js'));
      guardUnsaved(root2);
      const form = {
        isConnected: true,
        hasAttribute: () => false,
        matches: (sel) => sel === '[method="post"]' ? false : false,
        querySelector: (sel) => (sel.includes('textarea') ? {} : null),
      };
      const field = { type: 'text', closest: () => form };
      const leave = () => { let stopped = false; window.l.beforeunload({ preventDefault() { stopped = true; } }); return stopped; };
      root2.l.input({ target: field });
      assert.equal(leave(), true, 'a form with a textarea counts even without method="post"');
      root2.l.submit({ target: form });
      document.l['scx:sent']({ detail: { ok: false } });
      assert.equal(leave(), true, 'a refused send leaves the changes unsaved');
      root2.l.submit({ target: form });
      document.l['scx:sent']({ detail: { ok: true } });
      assert.equal(leave(), false, 'an accepted send clears them');
    } finally {
      delete global.document;
      delete global.window;
      box.done();
    }
    const api = read(root, 'public/js/core/api.js');
    assert.match(api, /new CustomEvent\('scx:sent', \{ detail: \{ ok \} \}\)/);
    assert.match(api, /if \(method === 'GET' \|\| background\) return send\(path, options\);/);
  });

  await check('ui decisions 64: lists show a placeholder until the page script is ready', () => {
    const lazy = read(root, 'public/js/core/lazy.js');
    assert.equal((lazy.match(/document\.documentElement\.dataset\.pageReady = '1'/g) || []).length, 2);
    const fb = read(root, 'public/css/components/feedback.css');
    assert.match(fb, /html:not\(\[data-page-ready\]\) \.staff-list:empty::before \{/);
    assert.match(read(root, 'public/css/base/reset.css'), /prefers-reduced-motion: reduce/);
  });

  await check('ui decisions 62: the password check only talks about roles when roles or units change', () => {
    const proof = read(root, 'public/js/components/proof-dialog.js');
    assert.match(proof, /export async function withProof\(send, \{ intro = '' \} = \{\}\)/);
    assert.match(proof, /t\(intro \|\| 'passkey\.confirmPassword'\)/);
    assert.match(proof, /export const ROLE_CHANGE = \{ intro: 'admin\.proof\.intro' \}/);
    const users = [];
    for (const f of files(path.join(root, 'public/js'), '.js')) {
      if (fs.readFileSync(f, 'utf8').includes('ROLE_CHANGE') && !f.endsWith('proof-dialog.js')) users.push(path.basename(f));
    }
    assert.deepEqual(users.sort(), ['admin-org.js', 'admin-roles.js', 'admin-user-roles.js']);
  });

  await check('ui decisions 60: one shared pager, hidden when everything fits on one page', async () => {
    const box = sandbox(root, { 'public/js/components/pager.js': 'components/pager.js' }, { 'core/dom.js': DOM_STUB, 'core/i18n.js': I18N_STUB });
    try {
      const { pager } = await import(box.url('components/pager.js'));
      const { calls } = await import(box.url('core/i18n.js'));
      const keys = { prev: 'k.prev', next: 'k.next', of: 'k.of' };
      assert.equal(pager({ offset: 0, size: 20, total: 12, go() {}, keys }).children.length, 0);
      const moves = [];
      const bar = pager({ offset: 20, size: 20, total: 45, go: (w) => moves.push(w), keys });
      assert.equal(bar.children.length, 3);
      assert.deepEqual(calls.find((c) => c[0] === 'k.of')[1], { from: '21', to: '40', total: '45' });
      const [prev, , next] = bar.children;
      await prev.listeners.click[0]();
      await next.listeners.click[0]();
      assert.deepEqual(moves, [0, 40]);
      const last = pager({ offset: 40, size: 20, total: 45, go() {}, keys });
      assert.equal(last.children[2].attrs.disabled, true);
    } finally {
      box.done();
    }
    const users = [];
    for (const f of files(path.join(root, 'public/js/pages'), '.js')) {
      const src = fs.readFileSync(f, 'utf8');
      if (src.includes("from '../components/pager.js'")) {
        users.push(path.basename(f));
        assert.match(src, /pagerBar\(\{/, path.basename(f));
      }
    }
    assert.ok(users.length >= 20, `${users.length} pages use the shared pager`);
    for (const v of files(path.join(root, 'views'), '.html')) {
      const html = fs.readFileSync(v, 'utf8');
      if (/class="(?:[^"]* )?pager[ "]/.test(html)) assert.match(html, /components\/pager\.css/, path.basename(v));
    }
  });

  await check('ui decisions 58: data tables share one look and never break inside a word', () => {
    const table = read(root, 'public/css/components/table.css');
    assert.match(rule(table, '.data-table'), /font-variant-numeric: tabular-nums/);
    assert.match(table, /\.data-table \.num, \.data-table \[data-num\] \{ text-align: end; white-space: nowrap; \}/);
    assert.match(table, /\.data-table--compact th, \.data-table--compact td \{/);
    const loose = [];
    for (const f of files(path.join(root, 'public/css'), '.css')) {
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        const sel = line.split('{')[0];
        if (/\b(th|td)\b/.test(sel) && /overflow-wrap: anywhere|word-break: break-all/.test(line)) loose.push(`${path.basename(f)}: ${sel.trim()}`);
      }
    }
    assert.deepEqual(loose, []);
    for (const [f, cls] of [
      ['public/js/pages/admissions-office-review.js', 'data-table ar-table'],
      ['public/js/pages/privacy-office.js', 'data-table po-table'],
      ['public/js/pages/grade-entry-grid.js', 'data-table data-table--compact gs-table'],
    ]) assert.ok(read(root, f).includes(cls), `${f} ${cls}`);
  });

  await check('ui decisions 74: the viewport check also opens tabs and dialogs', () => {
    const vp = read(root, 'scripts/check-viewports.mjs');
    assert.match(vp, /--first-only/);
    assert.match(vp, /function markTriggers\(kind\)/);
    assert.match(vp, /const measureStates = async/);
    assert.match(vp, /dialog\[open\]:modal/);
  });

  await check('ui decisions 73: UPDATING.md lists updates only under "Changes since v1.0.0", in date order, before the fork section', () => {
    const doc = read(root, '..', 'docs/UPDATING.md');
    const changes = doc.indexOf('\n## Changes since v1.0.0\n');
    const fork = doc.indexOf('\n## Updating an installation you changed (a fork)\n');
    const security = doc.indexOf('\n## Security updates\n');
    assert.ok(changes > 0 && fork > changes && security > fork);
    const end = doc.indexOf('\n## ', changes + 1);
    const entry = /^- \*\*(?:(20\d\d-\d\d-\d\d)|[^*]+\*\* \((20\d\d-\d\d-\d\d)\))/gm;
    assert.doesNotMatch(doc.slice(0, changes) + doc.slice(end), new RegExp(entry.source, 'm'), 'update entries only under Changes since v1.0.0');
    const dates = [...doc.slice(changes, end).matchAll(entry)].map((m) => m[1] || m[2]);
    assert.deepEqual(dates, [...dates].sort());
  });
}

module.exports = { decisionsUiChecks };
