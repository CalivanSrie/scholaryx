'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const STUBS = {
  'core/api.js': 'export const api = (...args) => globalThis.__scxStage.api(...args);',
  'core/dom.js': [
    'export const $ = (selector) => globalThis.__scxStage.$(selector);',
    'export const h = (tag, props, ...children) => globalThis.__scxStage.h(tag, props, ...children);',
    'export const icon = (name) => ({ icon: name });',
    'export const debounce = (fn) => fn;',
  ].join('\n'),
  'core/i18n.js': [
    'export const pick = (v) => (v && typeof v === "object" ? v.en || v.th || "" : v || "");',
    'export const t = (key, vars) => (vars ? `${key} ${Object.values(vars).join(" ")}` : key);',
    'export const getLang = () => "en";',
    'export const langLabel = (label, code) => `${label} (${code})`;',
  ].join('\n'),
  'core/toast.js': 'export const toast = (...args) => globalThis.__scxStage.toasts.push(args);',
  'core/errors.js': 'export const errorText = (err) => String((err && err.code) || err);',
  'components/confirm.js': 'export const confirmBox = async () => true; export const choiceBox = async (text, { choices }) => choices[0].value;',
  'components/proof-dialog.js': 'export const withProof = (fn) => fn({});\nexport const ROLE_CHANGE = {};',
  'components/import-panel.js': 'export const addImportButton = async () => null;',
  'components/grant-note.js': [
    'export const grantNote = () => ({ el: null, update() {} });',
    'export const waitingList = async () => null;',
    'export const grantMessage = (res, fallback) => ({ text: fallback, tone: "info" });',
  ].join('\n'),
  'pages/admin-second.js': 'export const setUpSecondAdmin = async () => {};',
  'pages/admin-invites.js': [
    'export const setInviteReady = () => {};',
    'export const inviteChoice = () => null;',
    'export const inviteChip = () => null;',
    'export const inviteActions = () => [];',
    'export const invitedNotice = () => null;',
    'export const inviteErrorText = (err) => String((err && err.code) || err);',
  ].join('\n'),
};
const REAL = ['pages/admin-org-data.js', 'pages/admin-user-roles.js', 'pages/admin-users.js', 'core/faculty.js'];

function element(tag, props = {}, children = []) {
  const listeners = {};
  return {
    tag, props: props || {}, children, hidden: true, listeners,
    addEventListener(type, fn) { listeners[type] = fn; },
    setAttribute() {}, removeAttribute() {},
    replaceChildren(...kids) { this.children = kids; },
    get textContent() { return text(this); },
    set textContent(value) { this.children = [String(value)]; },
  };
}
const text = (node) => (node == null || node === false ? '' : typeof node !== 'object' ? String(node)
  : Array.isArray(node) ? node.map(text).join('') : (node.children || []).flat(Infinity).map(text).join(''));

async function loadAdminPages(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-admin-pages-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  for (const [file, source] of Object.entries(STUBS)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), source);
  }
  for (const file of REAL) fs.copyFileSync(path.join(root, 'public', 'js', file), path.join(dir, file));
  const url = (file) => pathToFileURL(path.join(dir, file)).href;
  return {
    users: await import(url('pages/admin-users.js')),
    data: await import(url('pages/admin-org-data.js')),
    done: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function stage({ people = 300 } = {}) {
  const calls = [];
  const org = { rootId: 'ou_uni', units: [{ id: 'ou_uni', kind: 'university', code: 'UNI', name: { en: 'Uni' } }, { id: 'ou_eng', kind: 'faculty', parentId: 'ou_uni', code: 'ENG', name: { en: 'Engineering' } }] };
  const roles = { roles: [{ id: 'student', name: { en: 'Student' } }, { id: 'registrar', name: { en: 'Registrar' } }], permissions: [] };
  const users = Array.from({ length: people }, (_, i) => ({
    id: `u${i}`, studentId: `6600${String(i).padStart(4, '0')}`, email: `p${i}@example.org`, name: `Person ${i}`, role: 'student', active: true,
    roles: [{ roleId: i % 2 ? 'registrar' : 'student', scopeUnitId: 'ou_eng' }],
  }));
  const failNext = new Set();
  const elements = new Map();
  const s = {
    calls, org, roles, users, failNext, toasts: [],
    count: (p) => calls.filter((c) => c === p).length,
    $(selector) {
      if (!elements.has(selector)) elements.set(selector, element('div'));
      return elements.get(selector);
    },
    h: (tag, props, ...children) => element(tag, props, children),
    async api(p) {
      calls.push(p.replace(/\?.*$/, ''));
      await new Promise((r) => setTimeout(r, 5));
      if (failNext.delete(p)) throw Object.assign(new Error('busy'), { code: 'too_many_requests' });
      if (p === '/me') return { user: { id: 'admin' } };
      if (p.startsWith('/admin/users?')) return { users, faculties: [], adminCanHandleRequests: false, canInvite: false };
      if (p === '/admin/org-units') return structuredClone(org);
      if (p === '/admin/roles') return structuredClone(roles);
      throw new Error(`unexpected request ${p}`);
    },
  };
  return s;
}

async function adminPageChecks({ check, root }) {
  await check('admin accounts: opening Accounts with 300 people asks for the organisation and the roles once each', async () => {
    const s = stage();
    globalThis.__scxStage = s;
    const pages = await loadAdminPages(root);
    try {
      await pages.users.setUpUsers();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(s.count('/admin/org-units'), 1, `org requests: ${s.count('/admin/org-units')}`);
      assert.equal(s.count('/admin/roles'), 1, `roles requests: ${s.count('/admin/roles')}`);
      const rows = s.$('#user-list').children;
      assert.equal(rows.length, 300);
      assert.match(rows[1].textContent, /Registrar @ Engineering/);
      assert.match(rows[0].textContent, /Student @ Engineering/);

      s.$('#user-search').listeners.input({ target: { value: 'Person' } });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(s.count('/admin/org-units'), 1, 'a search reuses what was loaded');
      assert.equal(s.count('/admin/roles'), 1);

      s.org.units[1].name.en = 'Engineering (renamed)';
      s.roles.roles[1].name.en = 'Records office';
      await Promise.all([pages.data.loadOrg(true), pages.data.loadRoles(true)]);
      s.$('#user-search').listeners.input({ target: { value: '' } });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(s.count('/admin/org-units'), 2, 'an edit on the Organization tab loads it again');
      assert.match(s.$('#user-list').children[1].textContent, /Records office @ Engineering \(renamed\)/, 'names follow the edit');
    } finally {
      pages.done();
      delete globalThis.__scxStage;
    }
  });

  await check('admin accounts: a failed organisation or roles request is asked again next time, not kept', async () => {
    const s = stage({ people: 3 });
    globalThis.__scxStage = s;
    const pages = await loadAdminPages(root);
    try {
      s.failNext.add('/admin/org-units');
      await assert.rejects(Promise.all([pages.data.loadOrg(), pages.data.loadOrg()]), (e) => e.code === 'too_many_requests');
      assert.equal(s.count('/admin/org-units'), 1);
      assert.equal((await pages.data.loadOrg()).rootId, 'ou_uni');
      assert.equal(s.count('/admin/org-units'), 2);
    } finally {
      pages.done();
      delete globalThis.__scxStage;
    }
  });

  await check('admin grant note: a save with a first holder for the server and ordinary waiting cases shows the references of both', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-grant-note-'));
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
      for (const file of ['core/api.js', 'core/dom.js', 'core/i18n.js']) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), STUBS[file]);
      }
      fs.mkdirSync(path.join(dir, 'components'), { recursive: true });
      fs.copyFileSync(path.join(root, 'public', 'js', 'components', 'grant-note.js'), path.join(dir, 'components', 'grant-note.js'));
      const { grantMessage } = await import(pathToFileURL(path.join(dir, 'components', 'grant-note.js')).href);
      const first = { reference: 'WF-FIRST', confirmers: 0, paused: false, server: true };
      const saved = (...cases) => ({ grant: { waiting: { cases, confirmers: 0, noConfirmer: true, paused: false } } });
      const both = grantMessage(saved(first, { reference: 'WF-OTHER', confirmers: 2, paused: false, server: false }), 'done');
      assert.match(both.text, /grant\.savedFirst WF-FIRST/);
      assert.match(both.text, /grant\.alsoWaiting WF-OTHER/);
      assert.equal(both.tone, 'info');
      const nobody = grantMessage(saved(first, { reference: 'WF-NOONE', confirmers: 0, paused: false, server: false }), 'done');
      assert.match(nobody.text, /grant\.savedFirst WF-FIRST[\s\S]*grant\.alsoNoConfirmer WF-NOONE/);
      assert.equal(nobody.tone, 'error');
      const paused = grantMessage(saved(first, { reference: 'WF-PAUSED', confirmers: 0, paused: true, server: false }), 'done');
      assert.match(paused.text, /grant\.alsoPaused WF-PAUSED/);
      const members = grantMessage({ grant: { members: saved(first, { reference: 'WF-ROLE', confirmers: 1, server: false }).grant } }, 'done');
      assert.match(members.text, /WF-FIRST[\s\S]*grant\.alsoWaiting WF-ROLE/);
      assert.deepEqual(grantMessage(saved(first), 'done'), { text: 'grant.savedFirst WF-FIRST', tone: 'info' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

module.exports = { adminPageChecks };
