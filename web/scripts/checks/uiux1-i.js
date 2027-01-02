// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const FAKE_DOM = `
const byId = new Map();
class Node {}
class Text extends Node { constructor(v) { super(); this.value = String(v); } get textContent() { return this.value; } }
const camel = (s) => s.replace(/-([a-z])/g, (m, c) => c.toUpperCase());
const words = (s) => String(s || '').split(' ').filter(Boolean);
function simple(el, sel) {
  const tag = /^[a-z][a-z0-9]*/i.exec(sel);
  if (tag && el.tag !== tag[0]) return false;
  const nots = [...sel.matchAll(/:not\\(([^)]*)\\)/g)].map((m) => m[1]);
  if (nots.some((n) => n.split(',').some((x) => simple(el, x.trim())))) return false;
  const rest = sel.replace(/:not\\([^)]*\\)/g, '');
  for (const [, id] of rest.matchAll(/#([\\w-]+)/g)) if (el.attrs.id !== id) return false;
  for (const [, c] of rest.replace(/\\[[^\\]]*\\]/g, '').matchAll(/\\.([\\w-]+)/g)) if (!words(el.className).includes(c)) return false;
  for (const [, name, , value] of rest.matchAll(/\\[([\\w-]+)(="([^"]*)")?\\]/g)) {
    const have = el.getAttribute(name);
    if (have === null || (value !== undefined && have !== value)) return false;
  }
  return true;
}
function matches(el, selector) {
  return selector.split(',').some((one) => {
    const chain = one.trim().split(/\\s*>\\s*|\\s+/);
    if (!simple(el, chain.pop())) return false;
    let at = el.parent;
    while (chain.length) {
      if (!at) return false;
      if (simple(at, chain[chain.length - 1])) chain.pop();
      at = at.parent;
    }
    return true;
  });
}
class El extends Node {
  constructor(tag) {
    super();
    Object.assign(this, { tag, attrs: {}, kids: [], listeners: {}, dataset: {}, style: {}, className: '', hidden: false, disabled: false, checked: false, parent: null, open: false, files: [], _value: undefined, offsetParent: {} });
  }
  get children() { return this.kids.filter((c) => c instanceof El); }
  get childElementCount() { return this.children.length; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  get isConnected() { return true; }
  get id() { return this.attrs.id || ''; }
  set id(v) { this.attrs.id = v; }
  get value() {
    if (this._value !== undefined) return this._value;
    if (this.tag === 'select') {
      const all = this.querySelectorAll('option');
      const picked = all.find((o) => o.hasAttribute('selected')) || all[0];
      return picked ? picked.value : '';
    }
    return this.tag === 'textarea' ? this.textContent : '';
  }
  set value(v) { this._value = String(v); }
  get textContent() { return this.kids.map((c) => c.textContent).join(''); }
  set textContent(v) { this.kids = v === '' || v == null ? [] : [new Text(v)]; }
  get selectedOptions() { return this.querySelectorAll('option').filter((o) => o.value === this.value); }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'id') byId.set(String(v), this);
    if (k === 'value') this._value = String(v);
    if (k === 'class') this.className = String(v);
    if (k === 'checked') this.checked = true;
    if (k === 'disabled') this.disabled = true;
    if (k === 'hidden') this.hidden = true;
    if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v);
  }
  getAttribute(k) {
    if (k.startsWith('data-') && camel(k.slice(5)) in this.dataset) return String(this.dataset[camel(k.slice(5))]);
    return k in this.attrs ? this.attrs[k] : null;
  }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return this.getAttribute(k) !== null; }
  adopt(list) { return list.map((c) => { const n = c instanceof Node ? c : new Text(c); if (n instanceof El) n.parent = this; return n; }); }
  append(...c) { this.kids.push(...this.adopt(c)); }
  prepend(...c) { this.kids.unshift(...this.adopt(c)); }
  replaceChildren(...c) { this.kids = this.adopt(c); }
  insert(list, offset) { if (!this.parent) return; const at = this.parent.kids.indexOf(this) + offset; this.parent.kids.splice(at, 0, ...this.parent.adopt(list)); }
  before(...c) { this.insert(c, 0); }
  after(...c) { this.insert(c, 1); }
  remove() { if (this.parent) this.parent.kids = this.parent.kids.filter((c) => c !== this); this.parent = null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  async fire(type, extra = {}) { for (const fn of this.listeners[type] || []) await fn({ target: this, currentTarget: this, preventDefault() {}, ...extra }); }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  querySelectorAll(sel) { return [...this.walk()].filter((el) => matches(el, sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  matches(sel) { return matches(this, sel); }
  closest(sel) { let at = this; while (at && !matches(at, sel)) at = at.parent; return at; }
  focus() {}
  scrollIntoView() {}
  showModal() { this.open = true; }
  close() { this.open = false; return this.fire('close'); }
  reset() {}
}
const body = new El('body');
const root = new El('html');
const named = (id) => {
  if (!byId.has(id)) { const el = new El('div'); el.setAttribute('id', id); body.append(el); }
  return byId.get(id);
};
globalThis.Node = Node;
globalThis.El = El;
globalThis.document = {
  documentElement: root, body,
  createElement: (tag) => new El(tag),
  createElementNS: (ns, tag) => new El(tag),
  createTextNode: (v) => new Text(v),
  getElementById: named,
  querySelector: (sel) => (/^#[\\w-]+$/.test(sel) ? named(sel.slice(1)) : /^#[\\w-]+\\s/.test(sel) ? named(sel.slice(1).split(' ')[0]).querySelector(sel.slice(sel.indexOf(' ') + 1)) : body.querySelector(sel)),
  querySelectorAll: (sel) => body.querySelectorAll(sel),
  addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
};
globalThis.window = globalThis;
globalThis.location = { origin: 'http://127.0.0.1', pathname: '/', search: '', hash: '' };
globalThis.addEventListener = () => {};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
globalThis.stage = { toasts: [], asked: [], calls: [], answer: false, boot: { me: {} }, editors: [], imports: 0 };
globalThis.stage.api = async (url, options = {}) => {
  stage.calls.push([options.method || 'GET', url, options.body === undefined ? null : JSON.parse(JSON.stringify(options.body))]);
  const answer = stage.answers(url, options);
  if (answer instanceof Error) throw answer;
  return JSON.parse(JSON.stringify(answer === undefined ? {} : answer));
};
globalThis.refuse = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra });
`;

const STUBS = {
  'core/boot.js': 'export const boot = async () => stage.boot; export const start = (main) => { stage.started = main(); };',
  'core/api.js': 'export const api = (...a) => stage.api(...a); export const uploadFile = (...a) => stage.upload(...a); export class ApiError extends Error {}',
  'core/i18n.js': [
    'export const t = (key, vars) => (stage.words && stage.words[key] ? stage.words[key].replace(/\\{(\\w+)\\}/g, (_, k) => vars[k] ?? "") : vars ? `${key} ${Object.values(vars).join(" ")}` : key);',
    'export const pick = (v) => (v && typeof v === "object" ? v.en || v.th || "" : v || "");',
    'export const getLang = () => "en";',
    'export const LANGUAGES = [{ code: "th", label: "Thai" }, { code: "en", label: "English" }];',
    'export const textLine = (name, url) => [name.th, name.en, url].filter(Boolean).join(" | ");',
    'export const readLines = (lines) => lines.map((line) => ({ text: { en: line }, rest: [] }));',
    'export const langLabel = (label, code) => `${label} (${code})`;',
    'export const requiredLanguage = () => "en";',
    'export const languageName = (code) => code;',
    'export const hasText = () => false;',
  ].join('\n'),
  'core/toast.js': 'export const toast = (...a) => { stage.toasts.push(a); };',
  'core/errors.js': 'export const errorText = (err) => String((err && err.code) || err);',
  'core/format.js': 'export const formatDate = (v) => String(v); export const formatDateTime = (v) => String(v); export const formatNumber = (v) => String(v);',
  'core/features.js': 'export const featureOn = (key) => key !== "messages"; export const useFeatures = () => {};',
  'components/confirm.js': 'export const confirmBox = async (text, options = {}) => { stage.asked.push([text, options]); return stage.answer; }; export const choiceBox = async (text, options) => { stage.asked.push([text, options]); return options.choices[0].value; };',
  'components/proof-dialog.js': 'export const withProof = async (fn) => fn({}); export const withProofToken = async (purpose, fn) => fn({}); export const ROLE_CHANGE = {};',
  'components/block-editor.js': 'export const createBlockEditor = () => { let blocks = []; const editor = { set(next) { blocks = structuredClone(next || []); }, get() { return structuredClone(blocks); }, type(value) { blocks = value; } }; stage.editors.push(editor); return editor; };',
  'components/file-dialog.js': 'export const uploadErrorText = (err) => String(err && err.code);',
  'components/site-inbox.js': 'export const startInbox = async () => {};',
  'components/import-panel.js': 'export const addImportButton = () => { stage.imports += 1; };',
  'components/reveal.js': 'export const clampText = (v) => v; export const showMore = () => null; export const whenNear = () => {};',
  'components/states.js': 'export const errorState = () => null; export const skeletons = () => [];',
  'pages/admin-second.js': 'export const setUpSecondAdmin = async () => {};',
  'pages/admin-invites.js': 'export const setInviteReady = () => {}; export const inviteChoice = () => null; export const inviteChip = () => null; export const inviteActions = () => []; export const invitedNotice = () => {}; export const inviteErrorText = (e) => String(e && e.code);',
  'pages/admin-user-roles.js': 'export const openAssignments = () => {}; export const rolesText = () => ""; export const assignmentsReady = async () => ({ org: { units: [] } });',
};

function staged(root, { stubs = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-i-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  for (const file of stubs) fs.writeFileSync(path.join(dir, 'js', file), STUBS[file]);
  fs.writeFileSync(path.join(dir, 'fake-dom.mjs'), FAKE_DOM);
  return dir;
}

function play(root, stubs, body) {
  const dir = staged(root, { stubs });
  try {
    const file = path.join(dir, 'play.mjs');
    fs.writeFileSync(file, `import './fake-dom.mjs';\nconst js = (p) => import(new URL('./js/' + p, import.meta.url).href);\nconst out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
    const r = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 30000 });
    if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
    return JSON.parse(r.stdout.trim().split('\n').pop());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const SITE_STUBS = ['core/boot.js', 'core/api.js', 'core/i18n.js', 'core/toast.js', 'core/errors.js', 'core/format.js', 'core/features.js', 'components/confirm.js', 'components/proof-dialog.js', 'components/block-editor.js', 'components/file-dialog.js', 'components/site-inbox.js'];

const SITE_PAGE = `
const slide = (file, alt) => ({ file, url: '/media/' + file, alt, link: '', title: {}, text: {} });
const settings = { folder: 'edu', cta: { label: { th: 'สมัคร', en: 'Apply' }, url: '/a' }, menu: [], slides: [slide('one.webp', 'first')], footer: { address: { th: 'ที่อยู่เดิม', en: 'old address' }, phone: '0 2000 0000', email: ['a@example.edu'], links: [] } };
const snapshot = { settings, pages: [{ slug: '1', title: { en: 'News' }, published: true }], home: null, canChangeFolder: false };
const faculty = (code) => ({ code, kind: 'faculty', faculty: { th: 'คณะ' + code, en: 'Faculty ' + code }, cover: '', blocks: [], intro: {}, website: '', contact: {}, published: true, look: null, pages: [] });
const faculties = { folder: 'edu', canManage: true, kinds: ['faculty'], programs: [], looks: { themes: [], patterns: [] }, faculties: ['eng', 'sci'].map((code) => ({ code, kind: 'faculty', faculty: faculty(code).faculty, published: true })) };
const post = { slug: '1', title: { en: 'News', th: 'ข่าว' }, summary: {}, blocks: [], cover: '', coverUrl: '', published: true, pinned: false, attachments: [] };
stage.boot = { me: { permissions: ['site.edit'] } };
stage.answers = (url, options) => {
  if (url === '/site') return snapshot;
  if (url === '/site/faculties') return faculties;
  if (url.startsWith('/site/faculties/')) return { site: faculty(url.split('/')[3]) };
  if (url === '/site/pages/1') return { page: post };
  if (url === '/site/pages') return { ...snapshot, page: { ...post, ...options.body, slug: '1', attachments: [] } };
  return {};
};
stage.upload = async (url) => ({ ...snapshot, settings: { ...settings, slides: [...settings.slides, slide('two.webp', '')] } });
document.querySelector('#se-home').append(document.createElement('span'));
document.createElement('label').append(document.querySelector('#se-file-add'));
await js('pages/site-edit.js');
await stage.started;
const $ = (s) => document.querySelector(s);
const slides = () => $('#se-slides').children.map((li) => [li.dataset.file, li.querySelector('[data-slide="alt"]').value]);
const editButton = (list, n) => $(list).children[n].querySelectorAll('button')[0];
const click = async (el) => { await el.fire('click'); await tick(); };
`;

const PAGE_STUBS = ['core/boot.js', 'core/api.js', 'core/i18n.js', 'core/toast.js', 'core/errors.js', 'core/format.js', 'core/features.js', 'components/confirm.js', 'components/proof-dialog.js', 'components/import-panel.js', 'components/reveal.js', 'components/states.js', 'pages/admin-second.js', 'pages/admin-invites.js', 'pages/admin-user-roles.js'];

const FLOWS_PAGE = `
const step = { id: 's1', name: { en: 'One', th: 'หนึ่ง' }, approvers: [{ kind: 'advisor' }], mode: 'any', parallel: false, slaHours: 72, escalateTo: null, requireProof: false };
const data = { types: [{ type: 'leave', name: { en: 'Leave' }, steps: [step], custom: false }], canEdit: true, roles: [{ id: 'registrar', name: { en: 'Registrar' } }], permissions: [], kinds: ['advisor'], modes: ['any'], limits: { steps: 8, approvers: 5, slaHours: 2160 } };
stage.answers = (url, options) => {
  if (url === '/me') return { permissions: ['workflow.manage'] };
  if (url === '/admin/workflow/types') return data;
  if (options.method === 'POST' && stage.refuse) return refuse('invalid_fields', { data: { fields: { 'steps.0.slaHours': 'invalid' } } });
  return {};
};
const { setUpFlows } = await js('pages/admin-flows.js');
await setUpFlows();
const open = async () => {
  await document.querySelector('#flow-list').querySelector('button').fire('click');
  return document.body.querySelectorAll('dialog').at(-1);
};
const posts = () => stage.calls.filter((c) => c[0] === 'POST').map((c) => c[2].steps[0].slaHours);
const errorsOf = (dialog) => dialog.querySelectorAll('.form-error').filter((p) => !p.hidden).map((p) => p.textContent);
const attempt = async (value) => {
  const dialog = await open();
  const input = dialog.querySelector('#fl-0-sla');
  input.value = value;
  await input.fire('input');
  await dialog.querySelector('form').fire('submit');
  await tick();
  return { sent: posts(), errors: errorsOf(dialog), shown: dialog.querySelector('#fl-0-sla').value };
};
`;

const ORG_PAGE = `
const unit = (id, extra) => ({ id, kind: 'faculty', parentId: 'root', code: id, name: { en: id }, active: true, subtype: 'faculty', siteCode: '', ...extra });
const units = [{ id: 'root', kind: 'university', code: 'uni', name: { en: 'Uni' }, active: true }, unit('eng', { siteCode: 'eng' }), unit('library', { subtype: 'institute' }), unit('registry', { subtype: 'division' })];
stage.me = { permissions: ['admin.org'] };
stage.answers = (url) => {
  if (url === '/me') return stage.me;
  if (url === '/admin/org-units') return { units, rootId: 'root', subtypes: ['faculty', 'institute', 'division'], sites: [{ code: 'eng', name: { en: 'Engineering' }, path: '/edu/eng/' }] };
  return {};
};
const { setUpOrg } = await js('pages/admin-org.js');
const rows = () => document.querySelector('#org-tree').querySelectorAll('.org-row');
`;

function orgRoute(root, sitePages) {
  const routes = new Map();
  const ctx = {
    db: {}, auth: {}, mail: null,
    settings: { get: () => ({ sitePages }), audit() {} },
    access: { requireAny() {}, can: () => true, require() {}, tree: () => ({ list: [], rootId: 'r' }) },
    facultySites: { list: () => [{ code: 'eng', faculty: { en: 'Engineering' } }] },
  };
  require(path.join(root, 'server', 'api', 'org.js')).register((method, url, handler) => routes.set(`${method} ${url}`, handler), ctx);
  return routes.get('GET /api/admin/org-units')({ user: {} });
}

function usersRoute(root, users) {
  const routes = new Map();
  const asked = [];
  const access = {
    require() {}, role: () => null, tree: () => null, withheldOf: () => [],
    twoFactorRequired: (u) => u.role !== 'student',
    needsTwoFactorSetup: (u) => u.role !== 'student' && !(u.twoFactor && u.twoFactor.enabled),
  };
  const db = { listUsers: async (filter) => { asked.push(filter); return users.filter((u) => filter.active === undefined || (u.active !== false) === filter.active); }, updateUser() {}, listFaculties: async () => [] };
  require(path.join(root, 'server', 'api', 'users.js')).register((method, url, handler) => routes.set(`${method} ${url}`, handler), { db, auth: {}, access, settings: { get: () => ({}), audit() {} }, mail: null, demoGuard: null });
  return (query) => routes.get('GET /api/admin/users')({ user: { id: 'me' }, query: new URLSearchParams(query) });
}

async function consoleChecks({ check, root }) {
  await check('uiux1 admin-03: hours of -5 or 1.5 in an approval step are said to be wrong and nothing is sent, instead of being rounded and saved', async () => {
    for (const typed of ['-5', '1.5', '9999']) {
      const out = play(root, PAGE_STUBS, `${FLOWS_PAGE} return attempt('${typed}');`);
      assert.deepEqual(out.sent, [], `${typed}: nothing was sent`);
      assert.ok(out.errors.some((e) => e === 'workflow.flows.error.sla 2160'), `${typed}: ${out.errors}`);
      assert.equal(out.shown, typed, 'what was typed stays in the box');
    }
    const fine = play(root, PAGE_STUBS, `${FLOWS_PAGE} return attempt('48');`);
    assert.deepEqual([fine.sent, fine.errors], [[48], []]);
    const server = play(root, PAGE_STUBS, `${FLOWS_PAGE} stage.refuse = true; return attempt('48');`);
    assert.ok(server.errors.includes('workflow.flows.error.sla 2160'), `the server's refusal of the hours is named: ${server.errors}`);
  });

  await check('uiux1 admin-03: the server takes only a whole number of hours from 0 to the limit', async () => {
    const { cleanSteps, MAX_SLA_HOURS } = require(path.join(root, 'server', 'lib', 'workflow', 'flows.js'));
    const steps = (slaHours) => [{ id: 's1', name: { en: 'One', th: 'หนึ่ง' }, approvers: [{ kind: 'advisor' }], slaHours }];
    for (const bad of [-5, 1.5, MAX_SLA_HOURS + 1, '', '48', true, []])assert.throws(() => cleanSteps(steps(bad)), (e) => Boolean(e.fields && e.fields['steps.0.slaHours']), JSON.stringify(bad));
    for (const [given, kept] of [[undefined, 0], [null, 0], [0, 0], [48, 48]]) assert.equal(cleanSteps(steps(given))[0].slaHours, kept);
  });

  await check('uiux1 admin-07: the organisation tree names an institute or a division by its own kind, not as a faculty', async () => {
    const out = play(root, PAGE_STUBS, `${ORG_PAGE}
      await setUpOrg();
      return rows().map((r) => r.querySelector('.role-chip').textContent);`);
    assert.deepEqual(out, ['admin.org.kind.university', 'admin.org.kind.faculty', 'admin.org.subtype.institute', 'admin.org.subtype.division']);
  });

  await check('uiux1 admin-09: the website of a unit is its real address, as a link', async () => {
    const data = await orgRoute(root, { folder: 'campus' });
    assert.equal(data.sites[0].path, '/campus/eng/');
    assert.equal((await orgRoute(root, undefined)).sites[0].path, '/edu/eng/');
    const out = play(root, PAGE_STUBS, `${ORG_PAGE}
      await setUpOrg();
      return rows()[1].querySelector('.org-row__meta').querySelectorAll('a').map((a) => [a.getAttribute('href'), a.textContent]);`);
    assert.deepEqual(out, [['/edu/eng/', '/edu/eng/']]);
  });

  await check('uiux1 admin-13: the accounts list marks and can list exactly the accounts the overview counts as still to turn on two-step sign-in', async () => {
    const users = [
      { id: 'a', role: 'teacher' }, { id: 'b', role: 'staff', twoFactor: { enabled: true } }, { id: 'c', role: 'student' }, { id: 'd', role: 'admin', active: false }, { id: 'e', role: 'admin' },
    ];
    const list = usersRoute(root, users);
    const all = (await list({})).users;
    assert.deepEqual(all.map((u) => [u.id, u.twoFactorRequired]), [['a', true], ['b', true], ['c', false], ['d', true], ['e', true]]);
    assert.deepEqual((await list({ state: 'two_factor' })).users.map((u) => u.id), ['a', 'e']);
    const chips = play(root, PAGE_STUBS, `
      const person = (id, role, extra) => ({ id, role, name: id, email: id, active: true, roles: [], ...extra });
      stage.answers = (url) => (url === '/me' ? { user: { id: 'me' } } : { users: [person('teacher', 'teacher', { twoFactorRequired: true }), person('loose', 'staff', { twoFactorRequired: false }), person('done', 'staff', { twoFactorRequired: true, twoFactor: true })], faculties: [] });
      const { setUpUsers } = await js('pages/admin-users.js');
      await setUpUsers();
      return document.querySelector('#user-list').children.map((li) => li.textContent.includes('admin.users.twoFactorMissing'));`);
    assert.deepEqual(chips, [true, false, false]);
    assert.match(fs.readFileSync(path.join(root, 'views', 'admin.html'), 'utf8'), /<option value="two_factor" data-i18n="admin\.users\.twoFactorMissing">/);
    const link = play(root, PAGE_STUBS, `
      globalThis.Event = class { constructor(type) { this.type = type; } };
      El.prototype.dispatchEvent = function (event) { this.fire(event.type); };
      stage.answers = () => ({ users: { total: 3, off: 0, roles: {}, mustTwoFactorButOff: 2 }, checks: {}, server: {} });
      const state = document.querySelector('#user-state');
      let chosen = '';
      state.addEventListener('change', () => { chosen = state.value; });
      const { renderOverview } = await js('pages/admin-overview.js');
      await renderOverview();
      await document.querySelector('#overview').querySelector('.ov-alert').querySelector('a').fire('click');
      return chosen;`);
    assert.equal(link, 'two_factor');
  });

  await check('admin overview: the line about the server says the main number of Node.js only, and nothing about it on a demo site', async () => {
    const line = (lang, node) => play(root, PAGE_STUBS, `
      stage.words = { 'admin.ov.server': ${JSON.stringify(JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'))['admin.ov.server'])} };
      stage.answers = () => ({ users: { total: 3, off: 0, roles: {} }, checks: { database: 'json' }, server: { ${node} upSince: 'noon' } });
      const { renderOverview } = await js('pages/admin-overview.js');
      await renderOverview();
      return document.querySelector('#overview').querySelector('.field__hint').textContent;`);
    assert.equal(line('en', 'node: "26",'), 'Database json · Node 26 · running since noon');
    assert.equal(line('en', ''), 'Database json · running since noon');
    assert.equal(line('th', ''), 'ฐานข้อมูล json · ทำงานตั้งแต่ noon');
    const own = await overviewOf(root, null);
    assert.equal(own.server.node, process.versions.node.split('.')[0]);
    const demo = await overviewOf(root, {});
    assert.deepEqual(Object.keys(demo.server), ['upSince']);
    for (const answer of [own, demo]) assert.ok(!JSON.stringify(answer).includes(process.versions.node), 'the full version is sent');
  });
}

const lockedPage = (module, prepare) => `
stage.boot = { me: { dashboard: {} } };
stage.answers = () => refuse('demo_locked', { status: 403 });
document.documentElement.dataset.siteMode = 'demo';
${prepare}
await js('pages/${module}.js');
await stage.started;
await tick();
`;

const saidLocked = (box) => `
const box = document.querySelector('${box}');
return { hidden: box.hidden, said: box.textContent, link: box.querySelectorAll('a').map((a) => a.getAttribute('href')), toasts: stage.toasts.length };
`;

async function viewOnlyChecks({ check, root }) {
  const told = { hidden: false, said: 'sitemode.error.demo_locked admin.tab.overview', link: ['/console'], toasts: 0 };

  await check('uiux1 admin-12: backups, dashboard and system health say the part is locked and lead back, instead of an empty page', async () => {
    assert.deepEqual(play(root, PAGE_STUBS, `${lockedPage('backups', '')}${saidLocked('#bk-message')}`), told, 'backups');
    assert.deepEqual(play(root, PAGE_STUBS, `${lockedPage('dashboard', "document.querySelector('#db-settings').append(Object.assign(document.createElement('details'), { className: 'fold' }));")}${saidLocked('#db-message')}`), told, 'dashboard');
    const health = play(root, PAGE_STUBS, `${lockedPage('system-health', `
      const page = document.createElement('div');
      page.className = 'sh-page';
      for (const id of ['sh-message', 'sh-panel', 'sh-trends']) { const part = document.querySelector('#' + id); page.append(part); }
      document.body.append(page);`)}
      return { ...(() => { ${saidLocked('#sh-message')} })(), shown: document.body.querySelector('.sh-page').children.filter((c) => !c.hidden).map((c) => c.id) };`);
    assert.deepEqual(health, { ...told, shown: ['sh-message'] });
  });

  await check('uiux1 admin-04: in a window of the console the read-only administrator is told first and cannot press save or delete; asking windows stay as they are', async () => {
    const out = play(root, PAGE_STUBS, `
      const { holdDialog } = await js('pages/view-only.js');
      const { h } = await js('core/dom.js');
      const make = (method) => h('dialog', {}, h('form', method ? { method } : {}, h('button', { type: 'button', class: 'btn' }, 'cancel'), h('button', { type: 'button', class: 'btn btn--danger-soft' }, 'reset'), h('button', { type: 'submit', class: 'btn' }, 'save')));
      const editor = make('');
      const asking = make('dialog');
      holdDialog(editor);
      holdDialog(editor);
      holdDialog(asking);
      const look = (d) => [d.querySelectorAll('.ov-alert').map((p) => p.textContent), d.querySelectorAll('button').map((b) => b.disabled)];
      return { editor: look(editor), asking: look(asking) };`);
    assert.deepEqual(out, { editor: [['sitemode.readOnlyAdmin'], [false, true, true]], asking: [[], [false, false, false]] });
  });

  await check('uiux1 admin-04: the read-only administrator gets no add, delete or import buttons in the organisation, and no timetable import', async () => {
    const org = play(root, PAGE_STUBS, `${ORG_PAGE}
      stage.me = { permissions: ['admin.org'], demoReadOnly: true };
      await setUpOrg();
      return { buttons: [...new Set(rows().flatMap((r) => r.querySelectorAll('button').map((b) => b.textContent)))], imports: stage.imports };`);
    assert.deepEqual(org, { buttons: ['admin.org.edit'], imports: 0 });
    const timetable = play(root, PAGE_STUBS, `
      stage.answers = () => ({ terms: [], chosenTerm: '', currentTerm: '' });
      const imports = document.createElement('div');
      imports.className = 'tt-imports';
      document.querySelector('#timetable').append(imports);
      const { setUpTimetable } = await js('pages/admin-timetable.js');
      await setUpTimetable({ viewOnly: true });
      return { hidden: imports.hidden, note: document.querySelector('#timetable').querySelectorAll('.ov-alert').map((p) => p.textContent), term: document.querySelector('#tt-term').disabled };`);
    assert.deepEqual(timetable, { hidden: true, note: ['sitemode.readOnlyAdmin'], term: true });
  });
}

function demoClient(base) {
  let jar = '';
  return async function call(method, p, { body, cookie } = {}) {
    const headers = { Origin: base, 'X-Forwarded-For': '198.18.77.9' };
    if (cookie !== '' && (cookie || jar)) headers.Cookie = cookie || jar;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const set = res.headers.getSetCookie().map((c) => c.split(';')[0]);
    const session = set.find((c) => /^(__Host-)?scx_([a-z]+_)?sid=./.test(c));
    if (session) jar = session;
    const text = await res.text();
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, data, step: set.join('; ') };
  };
}

async function demoServerChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-demo-'));
  const at = (...parts) => path.join(tmp, ...parts);
  fs.mkdirSync(at('private'), { recursive: true });
  useSampleConfig(at('private'));
  fs.cpSync(path.join(root, 'scripts', 'fixtures', 'files'), at('data', 'files'), { recursive: true });
  const port = await testPort(process.env.SCX_UIUX1_I_PORT, 'SCX_UIUX1_I_PORT');
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1', NODE_ENV: 'development',
    SCX_PRIVATE_DIR: at('private'), SCX_UPLOAD_DIR: at('data', 'uploads'), SCX_SITE_DIR: at('data', 'site'), SCX_FORMS_DIR: at('data', 'files'), SCX_BACKUP_DIR: at('backups'),
    SCX_JSON_FILE: at('data', 'db.json'), SCX_SEED_FILE: SAMPLE_SEED, SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_SITE_MODE_LOCK: 'demo', SCX_DEMO_DB_URL: '', SCX_DB_URL: '', SCX_TRUST_PROXY: 'true', SCX_DEMO_EMAIL_DOMAIN: '', SCX_JOBS: '0',
  };
  let log = '';
  const server = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (x) => { log += x; });
  server.stderr.on('data', (x) => { log += x; });
  const call = demoClient(base);
  try {
    await waitForServer(server, port, () => log);
    let ready = false;
    for (let i = 0; i < 900 && !ready; i += 1) {
      const b = await call('GET', '/api/branding', { cookie: '' }).catch(() => ({ data: {} }));
      ready = Boolean(b.data && b.data.siteMode === 'demo');
      if (!ready) await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(ready, `the demo did not open:\n${log.slice(-2000)}`);
    const first = await call('POST', '/api/auth/demo/admin', { body: {}, cookie: '' });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    if (first.data.demoPass) assert.equal((await call('POST', '/api/auth/2fa/demo-pass', { body: {}, cookie: first.step })).status, 200);

    await check('uiux1 admin-04: every page tells the read-only administrator of the demo that nothing can be saved, not that typing is kept as a sample', async () => {
      const page = await call('GET', '/console');
      assert.equal(page.status, 200);
      const banner = /<div class="demo-banner"[\s\S]*?<\/div>/.exec(page.data)[0];
      const words = (lang) => JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
      assert.ok(['th', 'en'].some((lang) => words(lang)['sitemode.bannerViewOnly'] && banner.includes(words(lang)['sitemode.bannerViewOnly'])), banner);
      const visitor = await call('GET', '/login', { cookie: '' });
      assert.ok(['th', 'en'].some((lang) => visitor.data.includes(words(lang)['sitemode.banner'])), 'others keep the usual words');
    });

    await check('uiux1 admin-05: the bell of the read-only administrator shows no count that could never be cleared', async () => {
      const r = await call('GET', '/api/notifications');
      assert.equal(r.status, 200);
      assert.deepEqual([r.data.unread, r.data.items.filter((n) => n.unread).length], [0, 0]);
      assert.equal((await call('POST', '/api/notifications/seen', { body: {} })).status, 403, 'the demo lock is as it was');
    });

    await check('uiux1 admin-06: the demo is not sent the warning about where the key of the history is kept', async () => {
      const r = await call('GET', '/api/admin/overview');
      assert.equal(r.status, 200);
      assert.equal(r.data.auditKeyInPrivateFolder, false);
    });
  } finally {
    server.kill();
    await new Promise((r) => (server.exitCode !== null ? r() : server.once('exit', r)));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function overviewOf(root, demoGuard) {
  const routes = new Map();
  const ctx = {
    db: { name: 'json', listUsers: async () => [] }, access: { require() {}, can: () => false, twoFactorRequired: () => false }, mail: null, config: { app: { server: {} } },
    settings: { get: () => ({}), verifyAudit: () => ({ ok: true }), auditKeyInPrivateFolder: () => true }, features: { on: () => false }, signIns: null, demoGuard,
  };
  require(path.join(root, 'server', 'api', 'admin-overview.js')).register((method, url, handler) => routes.set(`${method} ${url}`, handler), ctx);
  return routes.get('GET /api/admin/overview')({ user: {} });
}

function samplePeople(root, data) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SCX_')));
  const r = spawnSync(process.execPath, [path.join('scripts', 'demo-people.js')], {
    cwd: root, encoding: 'utf8', timeout: 120000,
    env: { ...env, SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(data, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED, SCX_PRIVATE_DIR: path.join(data, 'private'), SCX_SITE_DIR: path.join(data, 'site') },
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
}

async function smallChecks({ check, root }) {
  await check('uiux1 admin-08: a picked time of a room keeps its dark background while the pointer is on it', async () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'bookings.css'), 'utf8');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m, order) => m[1].split(',').map((s) => ({ selector: s.trim(), body: m[2], order })));
    const weight = (s) => (s.replace(/:not\(/g, '(').match(/\.[\w-]+|:(?!:)[\w-]+/g) || []).length;
    const has = ['.bk-cell__button', '.bk-cell__button--picked', ':hover'];
    const applies = (s) => {
      const parts = (text) => text.match(/\.[\w-]+|:[\w-]+/g) || [];
      const nots = [...s.matchAll(/:not\(([^)]*)\)/g)].flatMap((m) => parts(m[1]));
      const own = s.replace(/:not\([^)]*\)/g, '');
      return /^(\.[\w-]+|:[\w-]+)+$/.test(own) && parts(own).every((p) => has.includes(p)) && !nots.some((p) => has.includes(p));
    };
    const won = rules.filter((r) => applies(r.selector) && /(^|;)\s*background:/.test(r.body)).sort((a, b) => weight(a.selector) - weight(b.selector) || a.order - b.order).pop();
    assert.match(won.body, /background: var\(--c-primary-strong\)/, won.selector);
  });

  await check('uiux1 admin-10: the sample data gives the science faculty its English name also when the unit was made from the Thai name alone', async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-units-'));
    try {
      samplePeople(root, data);
      const file = path.join(data, 'db.json');
      const db = JSON.parse(fs.readFileSync(file, 'utf8'));
      const unit = db.orgUnits.find((u) => u.name.th === 'คณะวิทยาศาสตร์');
      unit.name.en = unit.name.th;
      fs.writeFileSync(file, JSON.stringify(db));
      samplePeople(root, data);
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).orgUnits.find((u) => u.id === unit.id).name.en, 'Faculty of Science');
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
  });
}

async function recordChecks({ check, root }) {
  await check('uiux1 admin-11: within the wait after a backup the page says from when the next one can be made, before any password is asked', async () => {
    const { backupsWorld, PASSWORD } = require(path.join(root, 'scripts', 'checks', 'backups.js'));
    const w = await backupsWorld(root);
    try {
      const view = async () => (await w.call('GET', '/api/admin/backups', { user: await w.user('admin') })).out;
      assert.equal((await view()).runWait, 0);
      assert.equal((await w.call('POST', '/api/admin/backups/run', { user: await w.user('admin'), body: { password: PASSWORD } })).status, 200);
      const wait = (await view()).runWait;
      assert.ok(wait > 0 && wait <= 600, String(wait));
    } finally {
      w.cleanup();
    }
    const pressed = (runWait) => play(root, PAGE_STUBS, `
      stage.boot = { me: {} };
      const view = { schedule: { enabled: false, days: [1], hour: 2 }, keep: 5, folders: [], items: [], total: 0, restoreCommand: '', runWait: ${runWait} };
      stage.answers = (url, options) => (options.method === 'POST' ? refuse('too_many_backups', { retryAfter: 540 }) : view);
      const table = document.querySelector('#bk-list');
      table.append(document.createElement('tbody'));
      const wrap = document.createElement('div');
      wrap.className = 'bk-table-wrap';
      wrap.append(table);
      document.body.append(wrap);
      await js('pages/backups.js');
      await stage.started;
      await document.querySelector('#bk-run').fire('click');
      await tick();
      return { said: document.querySelector('#bk-message').textContent, sent: stage.calls.filter((c) => c[0] === 'POST').length };`);
    const known = pressed(540);
    assert.match(known.said, /^backups\.wait \d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/);
    assert.equal(known.sent, 0, 'nothing is asked while the wait is known');
    const learnt = pressed(0);
    assert.match(learnt.said, /^backups\.wait \d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/);
    assert.equal(learnt.sent, 1);
  });

  await check('uiux1 admin-15: giving a first protected right says in one short sentence that it waits, with the server commands behind "read more"', async () => {
    for (const lang of ['th', 'en']) {
      const words = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
      assert.doesNotMatch(words['grant.savedFirst'], /npm|--yes|docs\//, lang);
      assert.match(words['grant.savedFirst'], /\{refs\}/, lang);
      assert.match(words['grant.savedFirstMore'], /npm run grant:confirm[\s\S]*--yes/, lang);
    }
    const out = play(root, PAGE_STUBS, `
      const { sayGrant } = await js('pages/grant-said.js');
      sayGrant({ grant: { waiting: { cases: [{ server: true, reference: 'WF-1' }] } } }, { text: 'short', tone: 'info' });
      sayGrant({ grant: { members: { waiting: { cases: [{ server: false }] } } } }, { text: 'other', tone: 'info' });
      const [first, second] = stage.toasts;
      const more = first[0].querySelector('details');
      return { first: [more.querySelector('summary').textContent, more.querySelector('p').textContent, more.open, first[1]], second: second[0] };`);
    assert.deepEqual(out, { first: ['reveal.more', 'grant.savedFirstMore', false, { tone: 'info', persist: true }], second: 'other' });
  });

  await check('uiux1 admin-16: the list of who opened records shows no account code as a reference number', async () => {
    const { accessLogWorld } = require(path.join(root, 'scripts', 'checks', 'access-log.js'));
    const w = await accessLogWorld(root);
    try {
      await w.db.addDataAccess([w.row({ ref: w.ids.student }), w.row({ ref: 'REQ-7' })]);
      const answer = await w.call('GET', '/api/access-log', { user: await w.user('auditRoot'), query: {} });
      assert.deepEqual(answer.out.items.map((r) => r.ref).sort(), ['', 'REQ-7']);
    } finally {
      w.cleanup();
    }
  });
}

async function uiux1IChecks({ check, root }) {
  await recordChecks({ check, root });
  await smallChecks({ check, root });
  await consoleChecks({ check, root });
  await viewOnlyChecks({ check, root });
  await check('uiux1 admin-06: the real system still warns about the key of the history', async () => {
    assert.equal((await overviewOf(root, null)).auditKeyInPrivateFolder, true);
    assert.equal((await overviewOf(root, {})).auditKeyInPrivateFolder, false);
  });
  await demoServerChecks({ check, root });
  await check('uiux1 admin-01: adding a slide keeps everything typed and not yet saved, the captions of the other slides and a removed slide', async () => {
    const out = play(root, SITE_STUBS, `${SITE_PAGE}
      $('#se-foot-phone').value = '0 2000 9999';
      $('#se-foot-address-th').value = 'ที่อยู่ใหม่';
      $('#se-slides').children[0].querySelector('[data-slide="alt"]').value = 'typed caption';
      const input = $('#se-slide-file');
      input.files = [{ name: 'b.webp' }];
      await input.fire('change', { target: input });
      await tick();
      return { phone: $('#se-foot-phone').value, address: $('#se-foot-address-th').value, slides: slides() };`);
    assert.deepEqual(out, { phone: '0 2000 9999', address: 'ที่อยู่ใหม่', slides: [['one.webp', 'typed caption'], ['two.webp', '']] });
  });

  await check('uiux1 admin-01: saving a post does not overwrite the settings typed and not yet saved below it', async () => {
    const out = play(root, SITE_STUBS, `${SITE_PAGE}
      await click(editButton('#se-list', 0));
      $('#se-foot-phone').value = '0 2000 9999';
      await $('#se-editor').fire('submit');
      await tick();
      return { phone: $('#se-foot-phone').value, saved: stage.calls.some((c) => c[0] === 'POST' && c[1] === '/site/pages') };`);
    assert.deepEqual(out, { phone: '0 2000 9999', saved: true });
  });

  await check('uiux1 admin-02: closing or switching a faculty website with unsaved changes asks first, and keeps the text when the answer is no', async () => {
    const out = play(root, SITE_STUBS, `${SITE_PAGE}
      await click(editButton('#fc-list', 0));
      await click($('#fc-close'));
      const untouched = [stage.asked.length, $('#fc-editor').hidden];
      await click(editButton('#fc-list', 0));
      $('#fc-contact-phone').value = '123';
      await click($('#fc-close'));
      const afterClose = [stage.asked.length, $('#fc-editor').hidden, $('#fc-contact-phone').value];
      await click(editButton('#fc-list', 1));
      const afterSwitch = [stage.asked.length, $('#fc-contact-phone').value, stage.calls.filter((c) => c[1] === '/site/faculties/sci').length];
      stage.answer = true;
      await click(editButton('#fc-list', 1));
      return { untouched, afterClose, afterSwitch, agreed: [$('#fc-contact-phone').value, $('#fc-editor-title').textContent] };`);
    assert.deepEqual(out.untouched, [0, true], 'nothing changed: closed at once');
    assert.deepEqual(out.afterClose, [1, false, '123']);
    assert.deepEqual(out.afterSwitch, [2, '123', 0]);
    assert.deepEqual(out.agreed, ['', 'faculty.editTitle Faculty sci']);
  });

  await check('uiux1 admin-02: closing a post with unsaved changes asks first; an unchanged one and a saved one close at once', async () => {
    const out = play(root, SITE_STUBS, `${SITE_PAGE}
      await click($('#se-new'));
      await click($('#se-close'));
      const empty = [stage.asked.length, $('#se-editor').hidden];
      await click($('#se-new'));
      $('#se-title-en').value = 'Half written';
      await click($('#se-close'));
      const typed = [stage.asked.length, $('#se-editor').hidden, $('#se-title-en').value];
      await click(editButton('#se-list', 0));
      const other = [stage.asked.length, $('#se-title-en').value];
      await $('#se-editor').fire('submit');
      await tick();
      await click($('#se-close'));
      return { empty, typed, other, saved: [stage.asked.length, $('#se-editor').hidden] };`);
    assert.deepEqual(out, { empty: [0, true], typed: [1, false, 'Half written'], other: [2, 'Half written'], saved: [2, true] });
  });

  await check('uiux1 admin-14: deleting a faculty website is outside the floating save bar and the question names the website', async () => {
    const html = fs.readFileSync(path.join(root, 'views', 'site.html'), 'utf8');
    const bars = [...html.matchAll(/<div class="save-bar">([\s\S]*?)\n\s*<\/div>/g)].map((m) => m[1]);
    assert.ok(bars.some((b) => b.includes('id="fc-save"')), 'the bar of the faculty form is found');
    assert.ok(!bars.some((b) => b.includes('id="fc-delete"')), 'the delete button is not in a save bar');
    const out = play(root, SITE_STUBS, `${SITE_PAGE}
      await click(editButton('#fc-list', 1));
      await click($('#fc-delete'));
      return stage.asked[0][0];`);
    assert.equal(out, 'faculty.deleteConfirm Faculty sci');
    for (const lang of ['th', 'en']) assert.match(JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'))['faculty.deleteConfirm'], /\{name\}/, lang);
  });
}

module.exports = { uiux1IChecks };
